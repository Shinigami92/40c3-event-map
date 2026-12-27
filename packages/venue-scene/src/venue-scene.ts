import {
  pointInPolygon,
  type Point2D,
  type VenueArea,
  type VenueFlight,
  type VenueLabel,
  type VenueLevel,
  type VenueModel,
  type VenuePoi,
} from '@event-map/venue-model';
import {
  Box3,
  BufferGeometry,
  type Camera,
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
  MeshBasicMaterial,
  Plane,
  RingGeometry,
  CircleGeometry,
  CylinderGeometry,
  SphereGeometry,
  Vector3,
} from 'three';
import {
  extrudedLine,
  extrudedPolygon,
  flatPolygon,
  flightGeometry,
  lineSegments,
  mergeAndDispose,
} from './geometry.ts';
import type { LabelCandidate } from './labels.ts';

export const palette = {
  background: 0x14161c,
  floor: 0xd9d2c3,
  area: 0x6fa8dc,
  areaNow: 0xe8505b,
  areaSoon: 0xa78bfa,
  selected: 0xffd54f,
  self: 0x2b8cff,
  route: 0x22d3ee,
  selfOutdated: 0x8a94a6,
  ramp: 0xc9a94b,
  hole: 0x3a3f4b,
  obstacle: 0x8a8f99,
  column: 0x5d626c,
  stair: 0xb03a2e,
  step: 0xbdb29c,
  poi: 0x2fb36b,
} as const;

/** Vertical offsets (metres) that keep flat layers from z-fighting. */
const LAYER = { floorThickness: 0.2, area: 0.02, ramp: 0.03, hole: 0.04, stair: 0.05 } as const;
/**
 * The same layers for the depth buffer, which cannot tell centimetres apart far from the
 * camera: how many steps each is pushed back behind what lies or stands on it.
 */
const DEPTH_STEPS: Record<string, number> = { floors: 4, areas: 3, ramps: 2, holes: 1 };
const POI_HEIGHT = 1.5;
const POI_RADIUS = 0.6;
const AREA_OPACITY = 0.55;
const AREA_HIGHLIGHT_OPACITY = 0.8;
/** Opacity factor for levels shown as context below the active level. */
const CONTEXT_OPACITY = 0.3;
/** Event pins: big enough to see the whole venue at once. */
/** Labels sit slightly above the floor (metres). */
const LABEL_HEIGHT = 0.5;
const PIN = { radius: 1.6, height: 4, hover: 1 } as const;
/** Own position: a dot above the floor and the accuracy circle on it. */
const SELF = { radius: 1.1, height: 1.3, circleLayer: 0.07, beam: 4 } as const;
/** Opening angle of the heading beam. */
const BEAM_WIDTH = (70 * Math.PI) / 180;
/** Friends: a dot on a stick, so that they never look like the own position. */
export const FRIEND = { radius: 0.9, height: 2.2, stick: 0.12, circleLayer: 0.075 } as const;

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
  | { kind: 'marker'; marker: EventMarker }
  /** A room as a whole: its floor, its name on the map, or an area in it that was not meant. */
  | { kind: 'location'; locationId: string }
  | { kind: 'self' }
  | { kind: 'friend'; friendId: string };

/** The location ID behind a pick, or null for the own-position marker. */
export const pickLocationId = (pick: Pick): string | null =>
  pick.kind === 'area'
    ? pick.area.id
    : pick.kind === 'poi'
      ? pick.poi.id
      : pick.kind === 'marker'
        ? pick.marker.locationId
        : pick.kind === 'location'
          ? pick.locationId
          : null;

/** An area smaller than this on screen (pixels across) is not what a tap aims at. */
export const MIN_AREA_PICK_PIXELS = 16;

/** The user's own position, as drawn on the map. */
export interface OwnPositionMarker {
  levelId: string;
  point: Point2D;
  accuracyMeters: number;
  /** Drawn greyed out (for example a manual position not confirmed for a while). */
  outdated: boolean;
}

/** A tapped spot on the floor of the active display level. */
/** A route as drawn on the map: one polyline per floor, and the floor changes. */
export interface RouteDisplay {
  legs: { levelId: string; points: Point2D[] }[];
  transitions: {
    fromLevelId: string;
    toLevelId: string;
    point: Point2D;
    direction: 'up' | 'down';
  }[];
}

/** A friend's position as drawn on the map. */
export interface FriendMarker {
  id: string;
  /** Shown over the marker, if given. */
  name?: string;
  /** Another friend carries this name too: shown with a warning. */
  sharedName?: boolean;
  levelId: string;
  point: Point2D;
  accuracyMeters: number;
  color: number;
  /** Not current: drawn faded, without the accuracy area. */
  lastKnown: boolean;
  /** Shown under the marker, if given: since when it is not current. */
  caption?: string;
}

export interface FloorPick {
  levelId: string;
  point: Point2D;
  /** False if the tap missed the known floor outline and hit the level's plane instead. */
  onFloor: boolean;
}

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
  /**
   * Hit-tests event pins, areas and POIs on the active display level. An area without a name
   * stands for the room it lies in, as does one smaller on screen than
   * `MIN_AREA_PICK_PIXELS` (when `pixelsPerMeterAt` tells the scale at a distance from the
   * ray's origin), and so does bare floor inside a room's outline.
   */
  pick(raycaster: Raycaster, pixelsPerMeterAt?: (distance: number) => number): Pick | null;
  /** Highlights a location by ID, or clears the highlight. */
  select(locationId: string | null): void;
  /** Replaces the event pins and area tints. */
  setEventMarkers(markers: readonly EventMarker[]): void;
  /** Hit-tests the floor of the active display level, for placing positions. */
  pickFloor(raycaster: Raycaster): FloorPick | null;
  /** Shows or hides the user's own position. */
  setOwnPosition(marker: OwnPositionMarker | null): void;
  /**
   * Shows which way the user is looking (degrees clockwise from map north) as a beam on the
   * floor in front of the own marker, or hides it.
   */
  setOwnHeading(degrees: number | null): void;
  /** Replaces the friend markers (cheap to call often: objects are reused by ID). */
  setFriends(markers: readonly FriendMarker[]): void;
  /**
   * Enlarges person markers (own position, friends) when zoomed out, so that they stay
   * visible. Accuracy circles keep their real size.
   */
  setMarkerScale(scale: number): void;
  /** A height (world y) that nothing drawn rises above, whichever floor is shown. */
  topY(): number;
  /** Shows a route (drawn on each floor it uses), or removes it. */
  setRoute(route: RouteDisplay | null): void;
  /**
   * Screen positions of the active display level's labels, for `layoutLabels`. `width` and
   * `height` are the canvas size in CSS pixels.
   */
  projectLabels(camera: Camera, width: number, height: number): LabelCandidate[];
  dispose(): void;
}

/**
 * The floors from the lowest up, each followed by the intermediate levels on top of it. Goes by
 * `order`: a model's list of levels need not be sorted (`packages/positioning`, wire.ts).
 */
export function groupDisplayLevels(levels: readonly VenueLevel[]): VenueLevel[][] {
  const floors = levels.filter((level) => level.kind === 'floor').sort((a, b) => a.order - b.order);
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
  /** Escalators and staircases that end on this floor, from the one below. */
  arrivals: Group;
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

/**
 * Columns reach the ceiling. Where that is the floor of another level, they end below its
 * slab: a top in the same plane as that floor would flicker through it.
 */
function columnHeight(level: VenueLevel, levels: readonly VenueLevel[]): number {
  const top = level.baseAltitude + level.defaultHeight;
  const gap = 0.05;
  for (const { kind, baseAltitude } of levels) {
    const slab = baseAltitude - LAYER.floorThickness - gap;
    if (kind === 'floor' && slab > level.baseAltitude && top > slab && top <= baseAltitude + gap) {
      return slab - level.baseAltitude;
    }
  }
  return level.defaultHeight;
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
    const pushBack = <M extends Material>(m: M, layer: string) => {
      const steps = DEPTH_STEPS[layer];
      if (steps) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = steps * 0.1;
        m.polygonOffsetUnits = steps * 2;
      }
      return m;
    };

    // Plan space (x east, y north, z up) → world space (x east, y up, z south).
    const plan = new Group();
    plan.name = `level:${level.id}`;
    plan.rotation.x = -Math.PI / 2;
    plan.position.y = level.baseAltitude - altitudeOrigin;

    const addMesh = (
      geometry: BufferGeometry | null,
      color: number,
      name: string,
      parent: Group = plan,
    ) => {
      if (!geometry) return;
      geometries.push(geometry);
      const mesh = new Mesh(geometry, pushBack(material(new MeshLambertMaterial({ color })), name));
      mesh.name = name;
      parent.add(mesh);
    };
    /** Escalators and staircases, `lift` metres above where their own level has them. */
    const addFlights = (flights: readonly VenueFlight[], lift: number, parent: Group) => {
      const built = flights.map((flight) => ({
        kind: flight.kind,
        ...flightGeometry({
          ...flight,
          bottom: flight.bottom + lift,
          top: flight.top + lift,
        }),
      }));
      const bodies = (kind: VenueFlight['kind']) =>
        mergeAndDispose(built.filter((f) => f.kind === kind).map((f) => f.body));
      addMesh(bodies('escalator'), palette.ramp, 'escalators', parent);
      addMesh(bodies('stairs'), palette.step, 'staircases', parent);
      const handrails = mergeAndDispose(built.flatMap((f) => f.handrails));
      addMesh(handrails, palette.obstacle, 'handrails', parent);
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
        byLevel(model.columns, level.id).map((c) =>
          extrudedPolygon(c.polygon, 0, columnHeight(level, model.levels)),
        ),
      ),
      palette.column,
      'columns',
    );

    addFlights(byLevel(model.flights ?? [], level.id), 0, plan);
    // The floor they lead up to shows them too: the one below is hidden or faint then.
    const arrivals = new Group();
    arrivals.name = 'arrivals';
    if (level.kind === 'floor') {
      for (const from of model.levels) {
        const lift = from.baseAltitude - level.baseAltitude;
        // All flights of a level in between lead to the same floor; a first one ends halfway.
        const up = byLevel(model.flights ?? [], from.id);
        if (up.some((flight) => Math.abs(flight.top + lift) < 0.05)) {
          addFlights(up, lift, arrivals);
        }
      }
    }

    // Steps that no flight draws: lines on the floor.
    const stairs = byLevel(model.stairs, level.id).filter((stair) => !stair.flightId);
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
    for (const m of Object.values(areaMaterials)) pushBack(m, 'areas');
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
      arrivals,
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
    const bounds = new Box3().setFromObject(group);
    // Not part of the bounds, which say where the floor is: they reach down to the one below.
    for (const level of members) {
      const { plan, arrivals } = parts.get(level.id)!;
      if (arrivals.children.length > 0) plan.add(arrivals);
    }
    return { id: floor.id, level: floor, members, group, bounds };
  });
  const contentTop = Math.max(...displayLevels.map((display) => display.bounds.max.y));
  const labelsByLevel = new Map<string, VenueLabel[]>();
  for (const label of model.labels) {
    let list = labelsByLevel.get(label.levelId);
    if (!list) labelsByLevel.set(label.levelId, (list = []));
    list.push(label);
  }
  const displayOf = new Map<string, DisplayLevel>();
  const namedSpaces = new Set(model.spaces.filter((s) => s.name).map((s) => s.id));
  for (const display of displayLevels) {
    for (const level of display.members) displayOf.set(level.id, display);
  }

  // Own position marker: built once, re-parented into the level it is on.
  const selfMaterials = {
    dot: new MeshLambertMaterial({ color: palette.self }),
    base: new MeshBasicMaterial({ color: 0xffffff }),
    circle: new MeshBasicMaterial({
      color: palette.self,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    }),
    ring: new MeshBasicMaterial({
      color: palette.self,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    }),
  };
  const selfGeometries = {
    dot: new SphereGeometry(SELF.radius, 20, 14),
    base: new CircleGeometry(SELF.radius * 1.35, 32),
    circle: new CircleGeometry(1, 64),
    ring: new RingGeometry(0.96, 1, 64),
  };
  geometries.push(...Object.values(selfGeometries));
  const self = new Group();
  self.name = 'own-position';
  const selfDot = new Mesh(selfGeometries.dot, selfMaterials.dot);
  selfDot.position.z = SELF.height;
  selfDot.userData = { pick: { kind: 'self' } satisfies Pick };
  const selfBase = new Mesh(selfGeometries.base, selfMaterials.base);
  selfBase.position.z = SELF.circleLayer + 0.01;
  const selfCircle = new Mesh(selfGeometries.circle, selfMaterials.circle);
  const selfRing = new Mesh(selfGeometries.ring, selfMaterials.ring);
  for (const mesh of [selfCircle, selfRing]) mesh.position.z = SELF.circleLayer;
  // Heading beam: a translucent sector pointing along +y (north) before rotation.
  const beamGeometry = new CircleGeometry(SELF.beam, 24, Math.PI / 2 - BEAM_WIDTH / 2, BEAM_WIDTH);
  geometries.push(beamGeometry);
  const beamMaterial = new MeshBasicMaterial({
    color: palette.self,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const selfBeam = new Mesh(beamGeometry, beamMaterial);
  selfBeam.position.z = SELF.circleLayer + 0.005;
  selfBeam.visible = false;
  self.add(selfCircle, selfRing, selfBeam, selfBase, selfDot);
  let selfLevelId: string | null = null;

  // Friends: one group per friend, reused between updates.
  const friendGeometries = {
    dot: new SphereGeometry(FRIEND.radius, 18, 12),
    stick: new CylinderGeometry(FRIEND.stick, FRIEND.stick, FRIEND.height, 8).rotateX(Math.PI / 2),
  };
  geometries.push(...Object.values(friendGeometries));
  interface FriendObject {
    group: Group;
    dot: Mesh;
    stick: Mesh;
    circle: Mesh;
    ring: Mesh;
    materials: { dot: MeshLambertMaterial; circle: MeshBasicMaterial; ring: MeshBasicMaterial };
    levelId: string;
  }
  const friendObjects = new Map<string, FriendObject>();

  function createFriend(id: string): FriendObject {
    const materials = {
      dot: new MeshLambertMaterial({ color: 0xffffff }),
      circle: new MeshBasicMaterial({ transparent: true, opacity: 0.12, depthWrite: false }),
      ring: new MeshBasicMaterial({ transparent: true, depthWrite: false }),
    };
    const group = new Group();
    group.name = `friend:${id}`;
    const dot = new Mesh(friendGeometries.dot, materials.dot);
    dot.position.z = FRIEND.height;
    dot.userData = { pick: { kind: 'friend', friendId: id } satisfies Pick };
    const stick = new Mesh(friendGeometries.stick, materials.dot);
    stick.position.z = FRIEND.height / 2;
    const circle = new Mesh(selfGeometries.circle, materials.circle);
    const ring = new Mesh(selfGeometries.ring, materials.ring);
    for (const mesh of [circle, ring]) mesh.position.z = FRIEND.circleLayer;
    group.add(circle, ring, stick, dot);
    const friend = { group, dot, stick, circle, ring, materials, levelId: '' };
    scaleFriend(friend);
    return friend;
  }

  let markerScale = 1;
  function scaleFriend(friend: FriendObject) {
    friend.dot.scale.setScalar(markerScale);
    friend.dot.position.z = FRIEND.height * markerScale;
    friend.stick.scale.set(markerScale, markerScale, markerScale);
    friend.stick.position.z = (FRIEND.height * markerScale) / 2;
  }

  function disposeFriend(friend: FriendObject) {
    friend.group.removeFromParent();
    for (const material of Object.values(friend.materials)) material.dispose();
  }

  // Route: meshes per level, shown on the active level only (like pins).
  const routeMaterial = new MeshBasicMaterial({ color: palette.route });
  const routeObjects = new Map<string, Mesh[]>();
  const ROUTE = { width: 1, layer: 0.09, thickness: 0.05 } as const;

  let activeId: string | null = null;
  let selected: string | null = null;
  let statuses = new Map<string, LocationStatus>();

  function setMode(display: DisplayLevel, mode: LevelDisplayMode) {
    display.group.visible = mode !== 'hidden';
    for (const level of display.members) {
      const p = parts.get(level.id)!;
      // Pins only on the active level, so that they never point at the wrong floor.
      if (p.pinMesh) p.pinMesh.visible = mode === 'active';
      if (selfLevelId === level.id) self.visible = mode === 'active';
      for (const friend of friendObjects.values()) {
        if (friend.levelId === level.id) friend.group.visible = mode === 'active';
      }
      for (const mesh of routeObjects.get(level.id) ?? []) mesh.visible = mode === 'active';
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

    projectLabels(camera, width, height) {
      const active = displayLevels.find((d) => d.id === activeId);
      if (!active) return [];
      camera.updateMatrixWorld();
      // One metre to the camera's right, to measure the scale at each label.
      const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const world = new Vector3();
      const ndc = new Vector3();
      const ndcRight = new Vector3();
      const result: LabelCandidate[] = [];
      for (const level of active.members) {
        const p = parts.get(level.id)!;
        for (const label of labelsByLevel.get(level.id) ?? []) {
          p.plan.localToWorld(world.set(label.point[0], label.point[1], LABEL_HEIGHT));
          ndc.copy(world).project(camera);
          if (ndc.z < -1 || ndc.z > 1) continue; // behind the camera or beyond the far plane
          ndcRight.copy(world).add(right).project(camera);
          const x = ((ndc.x + 1) / 2) * width;
          const y = ((1 - ndc.y) / 2) * height;
          const pixelsPerMeter = Math.hypot(
            ((ndcRight.x - ndc.x) / 2) * width,
            ((ndcRight.y - ndc.y) / 2) * height,
          );
          result.push({ label, x, y, pixelsPerMeter });
        }
      }
      return result;
    },

    worldPosition(levelId, point) {
      const p = parts.get(levelId);
      if (!p) throw new Error(`unknown level ${levelId}`);
      return p.plan.localToWorld(new Vector3(point[0], point[1], 0));
    },

    pick(raycaster, pixelsPerMeterAt) {
      const active = displayLevels.find((d) => d.id === activeId);
      if (!active) return null;
      const room = (spaceId: string | undefined): Pick | null =>
        spaceId && namedSpaces.has(spaceId) ? { kind: 'location', locationId: spaceId } : null;
      const candidates: Object3D[] = [];
      if (self.visible && selfLevelId && displayOf.get(selfLevelId) === active) {
        candidates.push(selfDot);
      }
      for (const friend of friendObjects.values()) {
        if (friend.group.visible && displayOf.get(friend.levelId) === active) {
          candidates.push(friend.dot);
        }
      }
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
        if (!pick) continue;
        if (pick.kind !== 'area') return pick;
        if (!pick.area.name) return room(pick.area.spaceId) ?? pick;
        if (pixelsPerMeterAt) {
          const geometry = (hit.object as Mesh).geometry;
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          const pixels = 2 * geometry.boundingSphere!.radius * pixelsPerMeterAt(hit.distance);
          if (pixels < MIN_AREA_PICK_PIXELS) return room(pick.area.spaceId) ?? pick;
        }
        return pick;
      }
      // Bare floor: the room it belongs to, where rooms have outlines.
      const floor = this.pickFloor(raycaster);
      if (!floor?.onFloor) return null;
      const space = model.spaces.find(
        (s) =>
          s.name &&
          s.polygon &&
          displayOf.get(s.levelId) === active &&
          pointInPolygon(floor.point, s.polygon),
      );
      return space ? { kind: 'location', locationId: space.id } : null;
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

    pickFloor(raycaster) {
      const active = displayLevels.find((d) => d.id === activeId);
      if (!active) return null;
      const floorMeshes = active.members
        .map((level) => ({ level, mesh: parts.get(level.id)!.plan.getObjectByName('floors') }))
        .filter((entry): entry is { level: VenueLevel; mesh: Object3D } => !!entry.mesh);
      const hits = raycaster.intersectObjects(
        floorMeshes.map((entry) => entry.mesh),
        false,
      );
      // Prefer the floor itself over the stair levels between floors, which overlap it.
      const hit = hits.find((h) => h.object === floorMeshes[0]?.mesh) ?? hits[0];
      if (hit) {
        const { level } = floorMeshes.find((entry) => entry.mesh === hit.object)!;
        const local = parts.get(level.id)!.plan.worldToLocal(hit.point.clone());
        return { levelId: level.id, point: [local.x, local.y], onFloor: true };
      }
      // Missed the (possibly incomplete) floor outline: use the level's plane near its bounds.
      const plan = parts.get(active.id)!.plan;
      const plane = new Plane(new Vector3(0, 1, 0), -plan.getWorldPosition(new Vector3()).y);
      const point = raycaster.ray.intersectPlane(plane, new Vector3());
      if (!point || !active.bounds.clone().expandByScalar(20).containsPoint(point)) return null;
      const local = plan.worldToLocal(point.clone());
      return { levelId: active.id, point: [local.x, local.y], onFloor: false };
    },

    setRoute(route) {
      for (const meshes of routeObjects.values()) {
        for (const mesh of meshes) {
          mesh.removeFromParent();
          mesh.geometry.dispose();
        }
      }
      routeObjects.clear();
      if (!route) return;
      const add = (levelId: string, geometry: BufferGeometry | null, name: string) => {
        const p = parts.get(levelId);
        if (!p || !geometry) return;
        const mesh = new Mesh(geometry, routeMaterial);
        mesh.name = name;
        mesh.visible = displayOf.get(levelId)?.id === activeId;
        p.plan.add(mesh);
        let list = routeObjects.get(levelId);
        if (!list) routeObjects.set(levelId, (list = []));
        list.push(mesh);
      };
      for (const leg of route.legs) {
        // Boxes per segment plus round joints; all indexed, so they merge.
        const pieces = [
          ...extrudedLine(leg.points, ROUTE.width, ROUTE.layer, ROUTE.thickness),
          ...leg.points.map((point) => {
            const joint = new CircleGeometry(ROUTE.width / 2, 16);
            joint.translate(point[0], point[1], ROUTE.layer + ROUTE.thickness + 0.001);
            return joint;
          }),
        ];
        const geometry = mergeAndDispose(
          pieces.map((g) => {
            const flat = g.toNonIndexed();
            g.dispose();
            return flat;
          }),
        );
        add(leg.levelId, geometry, 'route');
      }
      for (const transition of route.transitions) {
        // An arrow at the staircase on the floor you leave, pointing up or down.
        const arrow = new ConeGeometry(1.2, 2.5, 20);
        arrow.rotateX(transition.direction === 'up' ? Math.PI / 2 : -Math.PI / 2);
        arrow.translate(transition.point[0], transition.point[1], 2.5);
        add(transition.fromLevelId, arrow, 'route-stairs');
        const arrival = new RingGeometry(1, 1.6, 32);
        arrival.translate(transition.point[0], transition.point[1], ROUTE.layer + 0.01);
        add(transition.toLevelId, arrival, 'route-arrival');
      }
      root.updateMatrixWorld(true);
    },

    setFriends(markers) {
      const ids = new Set(markers.map((m) => m.id));
      for (const [id, friend] of friendObjects) {
        if (!ids.has(id)) {
          disposeFriend(friend);
          friendObjects.delete(id);
        }
      }
      for (const marker of markers) {
        const p = parts.get(marker.levelId);
        if (!p) continue;
        let friend = friendObjects.get(marker.id);
        if (!friend) friendObjects.set(marker.id, (friend = createFriend(marker.id)));
        if (friend.levelId !== marker.levelId) {
          p.plan.add(friend.group);
          friend.levelId = marker.levelId;
        }
        const { dot, circle, ring } = friend.materials;
        for (const material of [dot, circle, ring]) material.color.setHex(marker.color);
        // Last known: faded, no accuracy area (it would suggest a current estimate).
        if (dot.transparent !== marker.lastKnown) {
          dot.transparent = marker.lastKnown;
          dot.needsUpdate = true; // the shader changes with transparency
        }
        dot.opacity = marker.lastKnown ? 0.45 : 1;
        ring.opacity = marker.lastKnown ? 0.35 : 0.75;
        friend.circle.visible = !marker.lastKnown;
        const radius = Math.max(marker.accuracyMeters, FRIEND.radius * 1.5);
        friend.circle.scale.setScalar(radius);
        friend.ring.scale.setScalar(marker.lastKnown ? FRIEND.radius * 1.5 : radius);
        friend.group.position.set(marker.point[0], marker.point[1], 0);
        friend.group.visible = displayOf.get(marker.levelId)?.id === activeId;
        friend.group.updateMatrixWorld(true);
      }
    },

    setMarkerScale(scale) {
      if (scale === markerScale) return;
      markerScale = scale;
      selfDot.scale.setScalar(scale);
      selfDot.position.z = SELF.height * scale;
      selfBase.scale.setScalar(scale);
      self.updateMatrixWorld(true);
      for (const friend of friendObjects.values()) {
        scaleFriend(friend);
        friend.group.updateMatrixWorld(true);
      }
    },

    topY: () =>
      contentTop +
      Math.max(
        PIN.hover + PIN.height + 2 * PIN.radius,
        (FRIEND.height + FRIEND.radius) * markerScale,
        (SELF.height + SELF.radius) * markerScale,
      ),

    setOwnPosition(marker) {
      self.removeFromParent();
      selfLevelId = marker?.levelId ?? null;
      const p = marker ? parts.get(marker.levelId) : undefined;
      if (!marker || !p) {
        selfLevelId = null;
        return;
      }
      self.position.set(marker.point[0], marker.point[1], 0);
      for (const mesh of [selfCircle, selfRing]) {
        mesh.scale.setScalar(Math.max(marker.accuracyMeters, SELF.radius * 1.5));
      }
      const color = marker.outdated ? palette.selfOutdated : palette.self;
      for (const material of [
        selfMaterials.dot,
        selfMaterials.circle,
        selfMaterials.ring,
        beamMaterial,
      ]) {
        material.color.setHex(color);
      }
      p.plan.add(self);
      self.visible = displayOf.get(marker.levelId)?.id === activeId;
      self.updateMatrixWorld(true);
    },

    setOwnHeading(degrees) {
      selfBeam.visible = degrees !== null;
      // Clockwise from north in a plan with y = north: a negative rotation around z.
      if (degrees !== null) selfBeam.rotation.z = -degrees * (Math.PI / 180);
      selfBeam.updateMatrixWorld();
    },

    dispose() {
      beamMaterial.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const p of parts.values()) {
        for (const m of p.materials) m.dispose();
        p.poiMesh?.dispose();
        p.pinMesh?.dispose();
      }
      for (const material of Object.values(selfMaterials)) material.dispose();
      for (const friend of friendObjects.values()) disposeFriend(friend);
      friendObjects.clear();
      routeMaterial.dispose();
      for (const meshes of routeObjects.values())
        for (const mesh of meshes) mesh.geometry.dispose();
      root.clear();
    },
  };
}
