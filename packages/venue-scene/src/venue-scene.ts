import type { Point2D, VenueArea, VenueLevel, VenueModel, VenuePoi } from '@event-map/venue-model';
import {
  Box3,
  BufferGeometry,
  Color,
  ConeGeometry,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Material,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  Raycaster,
  SphereGeometry,
  Vector3,
} from 'three';
import {
  extrudedLine,
  extrudedPolygon,
  flatPolygon,
  lineSegments,
  mergeAndDispose,
} from './geometry.ts';

export const palette = {
  background: 0x14161c,
  floor: 0xd9d2c3,
  area: 0x6fa8dc,
  areaNow: 0xe8505b,
  areaSoon: 0xa78bfa,
  selected: 0xffd54f,
  ramp: 0xc9a94b,
  hole: 0x3a3f4b,
  obstacle: 0x8a8f99,
  column: 0x5d626c,
  stair: 0xb03a2e,
  poi: 0x2fb36b,
} as const;

/** Vertical offsets (metres) that keep flat layers from z-fighting. */
const LAYER = { floorThickness: 0.2, area: 0.02, ramp: 0.03, hole: 0.04, stair: 0.05 } as const;
const POI_HEIGHT = 1.5;
const POI_RADIUS = 0.6;
const AREA_OPACITY = 0.55;
const AREA_HIGHLIGHT_OPACITY = 0.8;
/** Opacity factor for levels shown as context below the active level. */
const CONTEXT_OPACITY = 0.15;
/** Event pins: big enough to see the whole venue at once. */
const PIN = { radius: 1.6, height: 4, hover: 1 } as const;

export type LocationStatus = 'now' | 'soon';

export interface EventMarker {
  locationId: string;
  levelId: string;
  point: Point2D;
  status: LocationStatus;
}

export type Pick =
  | { kind: 'area'; area: VenueArea }
  | { kind: 'poi'; poi: VenuePoi }
  | { kind: 'marker'; marker: EventMarker };

/** The location ID behind any pick. */
export const pickLocationId = (pick: Pick) =>
  pick.kind === 'area' ? pick.area.id : pick.kind === 'poi' ? pick.poi.id : pick.marker.locationId;

/**
 * A floor level as the user sees it, together with the intermediate levels on top of it
 * (c3nav models stairs between floors as their own levels, for example "Level 0 → 1").
 */
export interface DisplayLevel {
  id: string;
  level: VenueLevel;
  members: VenueLevel[];
  group: Group;
  /** World-space bounds of everything on this display level. */
  bounds: Box3;
}

export type LevelDisplayMode = 'active' | 'context' | 'hidden';

export interface VenueScene {
  root: Group;
  displayLevels: DisplayLevel[];
  /** Shows one display level; with `showBelow`, lower levels are drawn translucent. */
  showLevel(displayLevelId: string, options?: { showBelow?: boolean }): void;
  /** The display level (floor) that a level belongs to. */
  displayLevelOf(levelId: string): DisplayLevel | undefined;
  /** World position of a venue point on a level. */
  worldPosition(levelId: string, point: Point2D): Vector3;
  /** Hit-tests event pins, areas and POIs on the active display level. */
  pick(raycaster: Raycaster): Pick | null;
  /** Highlights a location by ID, or clears the highlight. */
  select(locationId: string | null): void;
  /** Replaces the event pins and area tints. */
  setEventMarkers(markers: readonly EventMarker[]): void;
  dispose(): void;
}

export function groupDisplayLevels(levels: readonly VenueLevel[]): VenueLevel[][] {
  const floors = levels.filter((level) => level.kind === 'floor');
  return floors.map((floor) => [
    floor,
    ...levels.filter((level) => level.kind === 'intermediate' && level.onTopOf === floor.id),
  ]);
}

interface AreaMaterials {
  base: MeshLambertMaterial;
  now: MeshLambertMaterial;
  soon: MeshLambertMaterial;
  selected: MeshLambertMaterial;
}

interface LevelParts {
  plan: Group;
  materials: Material[];
  areaMaterials: AreaMaterials;
  areaMeshes: Mesh[];
  poiMesh: InstancedMesh | null;
  pois: VenuePoi[];
  pinMaterial: MeshLambertMaterial;
  pinMesh: InstancedMesh | null;
  pins: EventMarker[];
}

/** A downward-pointing pin with a round head, in plan space (z up), tip at z = 0. */
function createPinGeometry(): BufferGeometry {
  const cone = new ConeGeometry(PIN.radius * 0.55, PIN.height, 16);
  cone.rotateX(-Math.PI / 2); // tip (+y) now points down (-z)
  cone.translate(0, 0, PIN.height / 2);
  const head = new SphereGeometry(PIN.radius, 16, 12);
  head.translate(0, 0, PIN.height);
  return mergeAndDispose([cone, head])!;
}

export function buildVenueScene(model: VenueModel): VenueScene {
  const altitudeOrigin = Math.min(...model.levels.map((level) => level.baseAltitude));
  const root = new Group();
  root.name = `venue:${model.id}`;

  const geometries: BufferGeometry[] = [];
  const parts = new Map<string, LevelParts>();
  const poiGeometry = new SphereGeometry(POI_RADIUS, 12, 8);
  const pinGeometry = createPinGeometry();
  geometries.push(poiGeometry, pinGeometry);

  const byLevel = <T extends { levelId: string }>(items: readonly T[], levelId: string) =>
    items.filter((item) => item.levelId === levelId);

  function buildLevel(level: VenueLevel): LevelParts {
    const materials: Material[] = [];
    const material = <M extends Material>(m: M, baseOpacity = 1) => {
      m.userData['baseOpacity'] = baseOpacity;
      if (baseOpacity < 1) {
        m.transparent = true;
        m.opacity = baseOpacity;
        m.depthWrite = false;
      }
      materials.push(m);
      return m;
    };
    const levelHeight = level.defaultHeight;

    // Plan space (x east, y north, z up) → world space (x east, y up, z south).
    const plan = new Group();
    plan.name = `level:${level.id}`;
    plan.rotation.x = -Math.PI / 2;
    plan.position.y = level.baseAltitude - altitudeOrigin;

    const addMesh = (geometry: BufferGeometry | null, color: number, name: string) => {
      if (!geometry) return;
      geometries.push(geometry);
      const mesh = new Mesh(geometry, material(new MeshLambertMaterial({ color })));
      mesh.name = name;
      plan.add(mesh);
    };

    addMesh(
      mergeAndDispose(
        byLevel(model.floors, level.id).map((floor) =>
          extrudedPolygon(floor.polygon, -LAYER.floorThickness, LAYER.floorThickness),
        ),
      ),
      palette.floor,
      'floors',
    );
    addMesh(
      mergeAndDispose(
        byLevel(model.ramps, level.id).map((r) => flatPolygon(r.polygon, LAYER.ramp)),
      ),
      palette.ramp,
      'ramps',
    );
    addMesh(
      mergeAndDispose(
        byLevel(model.holes, level.id).map((h) => flatPolygon(h.polygon, LAYER.hole)),
      ),
      palette.hole,
      'holes',
    );
    addMesh(
      mergeAndDispose(
        byLevel(model.obstacles, level.id).map((o) =>
          extrudedPolygon(o.polygon, o.altitude, o.height),
        ),
      ),
      palette.obstacle,
      'obstacles',
    );
    addMesh(
      mergeAndDispose(
        byLevel(model.lineObstacles, level.id).flatMap((o) =>
          extrudedLine(o.line, o.width, o.altitude, o.height),
        ),
      ),
      palette.obstacle,
      'line-obstacles',
    );
    addMesh(
      mergeAndDispose(
        byLevel(model.columns, level.id).map((c) => extrudedPolygon(c.polygon, 0, levelHeight)),
      ),
      palette.column,
      'columns',
    );

    const stairs = byLevel(model.stairs, level.id);
    if (stairs.length > 0) {
      const geometry = lineSegments(
        stairs.map((s) => s.line),
        LAYER.stair,
      );
      geometries.push(geometry);
      const lines = new LineSegments(
        geometry,
        material(new LineBasicMaterial({ color: palette.stair })),
      );
      lines.name = 'stairs';
      plan.add(lines);
    }

    // Areas stay individual meshes so they can be picked, tinted and highlighted.
    const areaMaterials: AreaMaterials = {
      base: material(new MeshLambertMaterial({ color: palette.area }), AREA_OPACITY),
      now: material(new MeshLambertMaterial({ color: palette.areaNow }), AREA_HIGHLIGHT_OPACITY),
      soon: material(new MeshLambertMaterial({ color: palette.areaSoon }), AREA_HIGHLIGHT_OPACITY),
      selected: material(new MeshLambertMaterial({ color: palette.selected }), 0.9),
    };
    const areaMeshes = byLevel(model.areas, level.id).map((area) => {
      const geometry = flatPolygon(area.polygon, LAYER.area);
      geometries.push(geometry);
      const mesh = new Mesh(geometry, areaMaterials.base);
      mesh.name = area.id;
      mesh.userData = { pick: { kind: 'area', area } satisfies Pick };
      plan.add(mesh);
      return mesh;
    });

    const pois = byLevel(model.pois, level.id);
    let poiMesh: InstancedMesh | null = null;
    if (pois.length > 0) {
      poiMesh = new InstancedMesh(
        poiGeometry,
        material(new MeshLambertMaterial({ color: 0xffffff })),
        pois.length,
      );
      poiMesh.name = 'pois';
      const matrix = new Matrix4();
      const color = new Color(palette.poi);
      pois.forEach((poi, index) => {
        matrix.makeTranslation(poi.position[0], poi.position[1], POI_HEIGHT);
        poiMesh!.setMatrixAt(index, matrix);
        poiMesh!.setColorAt(index, color);
      });
      poiMesh.computeBoundingSphere();
      plan.add(poiMesh);
    }

    const pinMaterial = material(new MeshLambertMaterial({ color: 0xffffff }));
    return {
      plan,
      materials,
      areaMaterials,
      areaMeshes,
      poiMesh,
      pois,
      pinMaterial,
      pinMesh: null,
      pins: [],
    };
  }

  const displayLevels: DisplayLevel[] = groupDisplayLevels(model.levels).map((members) => {
    const group = new Group();
    const floor = members[0]!;
    group.name = `display-level:${floor.id}`;
    for (const level of members) {
      const built = buildLevel(level);
      group.add(built.plan);
      parts.set(level.id, built);
    }
    root.add(group);
    root.updateMatrixWorld(true);
    return { id: floor.id, level: floor, members, group, bounds: new Box3().setFromObject(group) };
  });
  const displayOf = new Map<string, DisplayLevel>();
  for (const display of displayLevels) {
    for (const level of display.members) displayOf.set(level.id, display);
  }

  let activeId: string | null = null;
  let selected: string | null = null;
  let statuses = new Map<string, LocationStatus>();

  function setMode(display: DisplayLevel, mode: LevelDisplayMode) {
    display.group.visible = mode !== 'hidden';
    for (const level of display.members) {
      const p = parts.get(level.id)!;
      // Pins only on the active level, so that they never point at the wrong floor.
      if (p.pinMesh) p.pinMesh.visible = mode === 'active';
      for (const m of p.materials) {
        const baseOpacity = m.userData['baseOpacity'] as number;
        const opacity = mode === 'context' ? baseOpacity * CONTEXT_OPACITY : baseOpacity;
        if (m.transparent !== opacity < 1) m.needsUpdate = true;
        m.transparent = opacity < 1;
        m.opacity = opacity;
        m.depthWrite = opacity === 1;
      }
    }
  }

  const color = new Color();
  function refreshHighlights() {
    for (const p of parts.values()) {
      for (const mesh of p.areaMeshes) {
        const status = statuses.get(mesh.name);
        mesh.material =
          mesh.name === selected
            ? p.areaMaterials.selected
            : status
              ? p.areaMaterials[status]
              : p.areaMaterials.base;
      }
      if (p.poiMesh) {
        p.pois.forEach((poi, i) => {
          color.setHex(poi.id === selected ? palette.selected : palette.poi);
          p.poiMesh!.setColorAt(i, color);
        });
        p.poiMesh.instanceColor!.needsUpdate = true;
      }
      if (p.pinMesh) {
        p.pins.forEach((pin, i) => {
          color.setHex(
            pin.locationId === selected
              ? palette.selected
              : pin.status === 'now'
                ? palette.areaNow
                : palette.areaSoon,
          );
          p.pinMesh!.setColorAt(i, color);
        });
        p.pinMesh.instanceColor!.needsUpdate = true;
      }
    }
  }

  return {
    root,
    displayLevels,

    showLevel(displayLevelId, options = {}) {
      const index = displayLevels.findIndex((d) => d.id === displayLevelId);
      if (index === -1) throw new Error(`unknown display level ${displayLevelId}`);
      activeId = displayLevelId;
      // Display levels are ordered by altitude (levels are sorted by the importer).
      displayLevels.forEach((display, i) => {
        setMode(
          display,
          i === index ? 'active' : i < index && options.showBelow ? 'context' : 'hidden',
        );
      });
    },

    displayLevelOf: (levelId) => displayOf.get(levelId),

    worldPosition(levelId, point) {
      const p = parts.get(levelId);
      if (!p) throw new Error(`unknown level ${levelId}`);
      return p.plan.localToWorld(new Vector3(point[0], point[1], 0));
    },

    pick(raycaster) {
      const active = displayLevels.find((d) => d.id === activeId);
      if (!active) return null;
      const candidates: Object3D[] = [];
      for (const level of active.members) {
        const p = parts.get(level.id)!;
        if (p.pinMesh) candidates.push(p.pinMesh);
        if (p.poiMesh) candidates.push(p.poiMesh);
        candidates.push(...p.areaMeshes);
      }
      for (const hit of raycaster.intersectObjects(candidates, false)) {
        if (hit.object instanceof InstancedMesh && hit.instanceId !== undefined) {
          const p = [...parts.values()].find(
            (x) => x.poiMesh === hit.object || x.pinMesh === hit.object,
          )!;
          return hit.object === p.pinMesh
            ? { kind: 'marker', marker: p.pins[hit.instanceId]! }
            : { kind: 'poi', poi: p.pois[hit.instanceId]! };
        }
        const pick = hit.object.userData['pick'] as Pick | undefined;
        if (pick) return pick;
      }
      return null;
    },

    select(locationId) {
      if (locationId === selected) return;
      selected = locationId;
      refreshHighlights();
    },

    setEventMarkers(markers) {
      statuses = new Map(markers.map((m) => [m.locationId, m.status]));
      for (const [levelId, p] of parts) {
        if (p.pinMesh) {
          p.plan.remove(p.pinMesh);
          p.pinMesh.dispose();
          p.pinMesh = null;
        }
        p.pins = markers.filter((m) => m.levelId === levelId);
        if (p.pins.length === 0) continue;
        p.pinMesh = new InstancedMesh(pinGeometry, p.pinMaterial, p.pins.length);
        p.pinMesh.name = 'event-pins';
        const matrix = new Matrix4();
        p.pins.forEach((pin, i) => {
          matrix.makeTranslation(pin.point[0], pin.point[1], PIN.hover);
          p.pinMesh!.setMatrixAt(i, matrix);
        });
        p.pinMesh.computeBoundingSphere();
        p.pinMesh.visible = displayOf.get(levelId)?.id === activeId;
        p.plan.add(p.pinMesh);
        // Keep picking correct before the next render updates world matrices.
        p.pinMesh.updateMatrixWorld(true);
      }
      refreshHighlights();
    },

    dispose() {
      for (const geometry of geometries) geometry.dispose();
      for (const p of parts.values()) {
        for (const m of p.materials) m.dispose();
        p.poiMesh?.dispose();
        p.pinMesh?.dispose();
      }
      root.clear();
    },
  };
}
