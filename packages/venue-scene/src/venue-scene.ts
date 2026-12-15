import type { VenueArea, VenueLevel, VenueModel, VenuePoi } from '@event-map/venue-model';
import {
  Box3,
  BufferGeometry,
  Color,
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
  areaSelected: 0xf4b400,
  ramp: 0xc9a94b,
  hole: 0x3a3f4b,
  obstacle: 0x8a8f99,
  column: 0x5d626c,
  stair: 0xb03a2e,
  poi: 0x2fb36b,
  poiSelected: 0xf4b400,
} as const;

/** Vertical offsets (metres) that keep flat layers from z-fighting. */
const LAYER = { floorThickness: 0.2, area: 0.02, ramp: 0.03, hole: 0.04, stair: 0.05 } as const;
const POI_HEIGHT = 1.5;
const POI_RADIUS = 0.6;
const AREA_OPACITY = 0.55;
/** Opacity factor for levels shown as context below the active level. */
const CONTEXT_OPACITY = 0.15;

export type Pick = { kind: 'area'; area: VenueArea } | { kind: 'poi'; poi: VenuePoi };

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
  /** Hit-tests areas and POIs on the active display level. */
  pick(raycaster: Raycaster): Pick | null;
  /** Highlights a location (area or POI) by ID, or clears the highlight. */
  select(locationId: string | null): void;
  dispose(): void;
}

export function groupDisplayLevels(levels: readonly VenueLevel[]): VenueLevel[][] {
  const floors = levels.filter((level) => level.kind === 'floor');
  return floors.map((floor) => [
    floor,
    ...levels.filter((level) => level.kind === 'intermediate' && level.onTopOf === floor.id),
  ]);
}

interface LevelParts {
  materials: Material[];
  areaMeshes: Mesh[];
  poiMesh: InstancedMesh | null;
  pois: VenuePoi[];
}

export function buildVenueScene(model: VenueModel): VenueScene {
  const altitudeOrigin = Math.min(...model.levels.map((level) => level.baseAltitude));
  const root = new Group();
  root.name = `venue:${model.id}`;

  const geometries: BufferGeometry[] = [];
  const parts = new Map<string, LevelParts>();
  const areaMaterialSelected = new MeshLambertMaterial({ color: palette.areaSelected });
  const poiGeometry = new SphereGeometry(POI_RADIUS, 12, 8);
  geometries.push(poiGeometry);

  const byLevel = <T extends { levelId: string }>(items: readonly T[], levelId: string) =>
    items.filter((item) => item.levelId === levelId);

  function buildLevel(level: VenueLevel): { object: Object3D; parts: LevelParts } {
    const materials: Material[] = [];
    const material = <M extends Material>(m: M) => (materials.push(m), m);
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

    // Areas stay individual meshes so they can be picked and highlighted.
    const areaMaterial = material(
      new MeshLambertMaterial({ color: palette.area, transparent: true, opacity: AREA_OPACITY }),
    );
    areaMaterial.userData['baseOpacity'] = AREA_OPACITY;
    areaMaterial.depthWrite = false;
    const areaMeshes = byLevel(model.areas, level.id).map((area) => {
      const geometry = flatPolygon(area.polygon, LAYER.area);
      geometries.push(geometry);
      const mesh = new Mesh(geometry, areaMaterial);
      mesh.name = area.id;
      mesh.userData = { pick: { kind: 'area', area } satisfies Pick, baseMaterial: areaMaterial };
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

    return { object: plan, parts: { materials, areaMeshes, poiMesh, pois } };
  }

  const displayLevels: DisplayLevel[] = groupDisplayLevels(model.levels).map((members) => {
    const group = new Group();
    const floor = members[0]!;
    group.name = `display-level:${floor.id}`;
    for (const level of members) {
      const built = buildLevel(level);
      group.add(built.object);
      parts.set(level.id, built.parts);
    }
    root.add(group);
    root.updateMatrixWorld(true);
    return { id: floor.id, level: floor, members, group, bounds: new Box3().setFromObject(group) };
  });

  let activeId: string | null = null;

  function setMode(display: DisplayLevel, mode: LevelDisplayMode) {
    display.group.visible = mode !== 'hidden';
    for (const level of display.members) {
      for (const m of parts.get(level.id)!.materials) {
        const baseOpacity = (m.userData['baseOpacity'] as number | undefined) ?? 1;
        const opacity = mode === 'context' ? baseOpacity * CONTEXT_OPACITY : baseOpacity;
        if (m.transparent !== opacity < 1) m.needsUpdate = true;
        m.transparent = opacity < 1;
        m.opacity = opacity;
        m.depthWrite = opacity === 1;
      }
    }
  }

  const color = new Color();
  let selected: string | null = null;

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

    pick(raycaster) {
      const active = displayLevels.find((d) => d.id === activeId);
      if (!active) return null;
      const candidates: Object3D[] = [];
      for (const level of active.members) {
        const p = parts.get(level.id)!;
        if (p.poiMesh) candidates.push(p.poiMesh);
        candidates.push(...p.areaMeshes);
      }
      for (const hit of raycaster.intersectObjects(candidates, false)) {
        if (hit.object instanceof InstancedMesh && hit.instanceId !== undefined) {
          const p = [...parts.values()].find((x) => x.poiMesh === hit.object)!;
          return { kind: 'poi', poi: p.pois[hit.instanceId]! };
        }
        const pick = hit.object.userData['pick'] as Pick | undefined;
        if (pick) return pick;
      }
      return null;
    },

    select(locationId) {
      if (locationId === selected) return;
      selected = locationId;
      for (const p of parts.values()) {
        for (const mesh of p.areaMeshes) {
          mesh.material =
            mesh.name === locationId
              ? areaMaterialSelected
              : (mesh.userData['baseMaterial'] as Material);
        }
        if (p.poiMesh) {
          p.pois.forEach((poi, i) => {
            color.setHex(poi.id === locationId ? palette.poiSelected : palette.poi);
            p.poiMesh!.setColorAt(i, color);
          });
          p.poiMesh.instanceColor!.needsUpdate = true;
        }
      }
    },

    dispose() {
      for (const geometry of geometries) geometry.dispose();
      for (const p of parts.values()) {
        for (const m of p.materials) m.dispose();
        p.poiMesh?.dispose();
      }
      areaMaterialSelected.dispose();
      root.clear();
    },
  };
}
