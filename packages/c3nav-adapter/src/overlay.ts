import {
  distanceToPolygon,
  localProjection,
  pointInPolygon,
  ringCentroid,
  type Point2D,
  type Polygon,
  type VenueLevel,
  type VenueModel,
  type VenuePoi,
  type VenueSpace,
} from '@event-map/venue-model';
import { z } from 'zod';
import { convertC3navBundle, isPlaceholderTitle } from './convert.ts';
import { buildFlights, rampAxis, rampLineId } from './flights.ts';
import { c3navToWgs84 } from './projection.ts';
import type { RawBundle, RawBundleMeta, RawProjection } from './raw-schemas.ts';
import {
  defaultSyntheticFloorOptions,
  samplePolyline,
  synthesizeFloors,
} from './synthetic-floors.ts';

/*
 * Lays what c3nav shows its guests over a venue model that has its own hall outlines
 * (docs/VENUE-DATA.md, "c3nav overlay"). c3nav keeps buildings, rooms and doors to itself, so
 * the outlines stay; its areas, points of interest, obstacles, stairs, elevators, labels and
 * Hub IDs are added, moved into the model's frame by the map's own georeference.
 */

const slug = z.string().min(1);
const side = z.enum(['north', 'east', 'south', 'west']);

/** `events/<id>/c3nav-overlay.json`: which parts of the two maps are the same place. */
export const c3navOverlaySchema = z.object({
  description: z.string(),
  baseUrl: z.url(),
  /** Shown wherever the map is shown. */
  attribution: z.string().min(1),
  /** Who allowed the use of the data, when, and for what. */
  permission: z.string().min(1),
  /** c3nav level (its short label) → level of the model. Others are added after them. */
  levels: z.record(z.string(), slug),
  /** c3nav space (its slug) → space of the model (its slug), for halls that both have. */
  spaces: z.record(z.string(), slug),
  /**
   * c3nav spaces whose public bounding box is floor, for box-shaped ones along the map's
   * axes. For a hall that both maps have it replaces the hall's outline on that level, which
   * is the whole building's; `clip` cuts it to that outline where a corner is missing.
   */
  floors: z.array(z.object({ space: slug, clip: z.boolean().default(false) })),
  /**
   * c3nav ramp (its ID) → where that escalator goes up to, for those the openings in the floor
   * above do not tell (`flights.ts`; the build warns about them).
   */
  escalatorsUp: z.record(z.string(), side).optional(),
  /**
   * c3nav space (its ID) → how to climb the staircase in it: where the first flight goes up to
   * and, where a second one comes back beside it, on which side the first one is. For
   * staircases without an escalator beside them; the build warns about others.
   */
  staircases: z.record(z.string(), z.object({ up: side, first: side.optional() })).optional(),
});
export type C3navOverlay = z.infer<typeof c3navOverlaySchema>;

export interface OverlayResult {
  model: VenueModel;
  warnings: string[];
}

/** Stairs that only serve an evacuation: never part of a route. */
const FIRE_ESCAPE = /\bfire escape\b/i;
/** Spaces in these groups become points of interest: their outline is not public. */
const TOILET_GROUP = /\bWC\b/i;
/** How far something must reach out of the known floors to need a floor of its own (metres). */
const FLOOR_TOLERANCE = 1.5;
/** A floor of its own reaches over to a known one that is this close (metres). */
const JOIN_DISTANCE = 3;
/**
 * On a floor without any outline little is public, a corridor with a point per room: gather
 * what is further apart there, so that it is one floor (metres).
 */
const SPARSE_CELL_SIZE = 12;
/** The floor taken around a room of which only a point is public (metres to each side). */
const ROOM_MARGIN = 2;
/** Zoom up to which a hall's name comes before what is in the hall, as on c3nav's map. */
const HALL_LABEL_MAX_ZOOM = 1.8;

const round = (value: number) => Math.round(value * 100) / 100;

/** The part of a ring inside a convex, counter-clockwise ring (Sutherland–Hodgman). */
export function clipToConvex(ring: readonly Point2D[], convex: readonly Point2D[]): Point2D[] {
  let result = [...ring];
  convex.forEach((a, i) => {
    const b = convex[(i + 1) % convex.length]!;
    const side = ([x, y]: Point2D) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    const input = result;
    result = [];
    input.forEach((point, k) => {
      const previous = input.at(k - 1)!;
      const [s, t] = [side(previous), side(point)];
      if (s >= 0 !== t >= 0) {
        const f = s / (s - t);
        result.push([
          round(previous[0] + (point[0] - previous[0]) * f),
          round(previous[1] + (point[1] - previous[1]) * f),
        ]);
      }
      if (t >= 0) result.push(point);
    });
  });
  return result;
}

/**
 * The middle line of an escalator, drawn as a ramp between two floors: along its longest
 * edge, with a point every metre, so that routing sees one staircase and not two ends.
 */
export function rampLine(ring: readonly Point2D[]): Point2D[] {
  const { a, b } = rampAxis(ring);
  return samplePolyline([a, b], 1).map(([x, y]) => [round(x), round(y)]);
}

const around = ([x, y]: Point2D, margin: number): Point2D[] => [
  [x - margin, y],
  [x, y - margin],
  [x + margin, y],
  [x, y + margin],
];

/** The point just inside a ring's edge that is nearest to a point outside, and how far it is. */
function nearestInside([px, py]: Point2D, ring: readonly Point2D[]) {
  let best = { distance: Infinity, point: [px, py] as Point2D };
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    const [dx, dy] = [bx - ax, by - ay];
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
    const [x, y] = [ax + t * dx, ay + t * dy];
    const distance = Math.hypot(x - px, y - py);
    if (distance === 0 || distance >= best.distance) return;
    const over = (distance + 1) / distance;
    best = { distance, point: [round(px + (x - px) * over), round(py + (y - py) * over)] };
  });
  return best;
}

/** Leaves out fire escapes between floors, and in-between levels with nothing left on them. */
function withoutFireEscapes(raw: RawBundle): RawBundle {
  const between = new Set(raw.levels.filter((l) => l.on_top_of !== null).map((l) => l.id));
  const dropped = new Set(
    raw.spaces
      .filter((s) => between.has(s.level) && FIRE_ESCAPE.test(s.title ?? ''))
      .map((s) => s.id),
  );
  const keep = <T extends { space: number }>(items: T[]) =>
    items.filter((item) => !dropped.has(item.space));
  const result: RawBundle = {
    ...raw,
    spaces: raw.spaces.filter((space) => !dropped.has(space.id)),
    areas: keep(raw.areas),
    pois: keep(raw.pois),
    obstacles: keep(raw.obstacles),
    lineobstacles: keep(raw.lineobstacles),
    columns: keep(raw.columns),
    holes: keep(raw.holes),
    ramps: keep(raw.ramps),
    stairs: keep(raw.stairs),
  };
  const used = new Set(result.spaces.map((space) => space.level));
  result.levels = raw.levels.filter((level) => !between.has(level.id) || used.has(level.id));
  return result;
}

export function overlayC3nav(
  base: VenueModel,
  bundle: RawBundle,
  projection: RawProjection,
  meta: RawBundleMeta,
  overlay: C3navOverlay,
): OverlayResult {
  if (base.source.kind !== 'osm') throw new Error('the overlay needs a model with an origin');
  const raw = withoutFireEscapes(bundle);
  const { model: added, warnings } = convertC3navBundle(raw, meta, {
    venueId: base.id,
    venueName: base.name,
  });

  const { toLocal } = localProjection(base.source.origin);
  const toWgs84 = c3navToWgs84(projection);
  const place = (point: Point2D): Point2D => {
    const { lat, lon } = toWgs84(point);
    return toLocal(lat, lon);
  };
  const placeRings = (polygon: Polygon): Polygon => polygon.map((ring) => ring.map(place));

  // Levels: the model's own first and in their order, new ones after them, floors first. A
  // level's place in the list is what friends send each other (packages/positioning, wire).
  const levels = base.levels.map((level) => ({ ...level }));
  const levelIds = new Map<string, string>();
  const newLevels: { level: VenueLevel; c3navId: number }[] = [];
  for (const rawLevel of raw.levels) {
    const id = `c3nav:level:${rawLevel.id}`;
    const level = added.levels.find((l) => l.id === id)!;
    const ownId = overlay.levels[rawLevel.short_label];
    const own = levels.find((l) => l.id === ownId);
    if (ownId && !own) throw new Error(`c3nav overlay: the model has no level ${ownId}`);
    levelIds.set(id, own?.id ?? id);
    if (own) {
      Object.assign(own, {
        name: level.name,
        baseAltitude: level.baseAltitude,
        order: level.order,
      });
    } else newLevels.push({ level, c3navId: rawLevel.id });
  }
  for (const label of Object.keys(overlay.levels)) {
    if (!raw.levels.some((level) => level.short_label === label)) {
      throw new Error(`c3nav overlay: c3nav has no level ${label}`);
    }
  }
  const levelOf = (id: string) => levelIds.get(id)!;
  newLevels.sort(
    (a, b) =>
      Number(a.level.kind === 'intermediate') - Number(b.level.kind === 'intermediate') ||
      a.c3navId - b.c3navId,
  );
  for (const { level } of newLevels) {
    levels.push(level.onTopOf ? { ...level, onTopOf: levelOf(level.onTopOf) } : level);
  }
  const isFloor = new Set(levels.filter((l) => l.kind === 'floor').map((l) => l.id));

  // Halls both maps have keep the model's space; toilets become points of interest.
  const rawSpaces = new Map(raw.spaces.map((space) => [`c3nav:${space.id}`, space]));
  const places = new Map(raw.locations.map((location) => [`c3nav:${location.id}`, location]));
  const groupTitles = new Map(raw.locationgroups.map((group) => [group.id, group.title ?? '']));
  const baseSpaces = base.spaces.map((space) => ({ ...space }));
  const bySlug = new Map(baseSpaces.map((space) => [space.slug, space]));
  const c3navSlugs = new Set(added.spaces.map((space) => space.slug));
  const locationIds = new Map<string, string>();
  const spaces: VenueSpace[] = [];
  const toilets: VenuePoi[] = [];
  const aliases: Record<string, string> = { ...base.aliases };
  for (const [from, to] of Object.entries(overlay.spaces)) {
    if (!bySlug.has(to)) throw new Error(`c3nav overlay: the model has no space ${to}`);
    if (!c3navSlugs.has(from)) warnings.push(`c3nav has no space ${from} any more`);
  }
  for (const space of added.spaces) {
    const own = bySlug.get(overlay.spaces[space.slug ?? ''] ?? '');
    if (own) {
      locationIds.set(space.id, own.id);
      aliases[space.slug!] = own.id;
      continue;
    }
    const levelId = levelOf(space.levelId);
    // Between floors there is nothing to find, only stairs and landings.
    if (!isFloor.has(levelId)) continue;
    const at = places.get(space.id)?.point;
    const point = at ? place([at[1], at[2]]) : undefined;
    const { name, slug: spaceSlug } = space;
    const named = {
      ...(name && !isPlaceholderTitle(name) ? { name } : {}),
      ...(spaceSlug ? { slug: spaceSlug } : {}),
    };
    const groups = (rawSpaces.get(space.id)?.groups ?? []).map((id) => groupTitles.get(id) ?? '');
    if (point && groups.some((group) => TOILET_GROUP.test(group))) {
      toilets.push({
        id: space.id,
        levelId,
        ...named,
        groups: ['Toilet', ...groups],
        position: point,
      });
      continue;
    }
    locationIds.set(space.id, space.id);
    spaces.push({
      id: space.id,
      levelId,
      ...named,
      outside: space.outside,
      ...(point ? { point } : {}),
    });
  }
  const inSpace = (id: string | undefined) => {
    const spaceId = id && locationIds.get(id);
    return spaceId ? { spaceId } : {};
  };

  const areas = added.areas.map(({ spaceId, ...area }) => ({
    ...area,
    levelId: levelOf(area.levelId),
    ...inSpace(spaceId),
    polygon: placeRings(area.polygon),
  }));
  const pois = added.pois.map(({ spaceId, ...poi }) => ({
    ...poi,
    levelId: levelOf(poi.levelId),
    ...inSpace(spaceId),
    position: place(poi.position),
  }));
  const placePolygons = <T extends { levelId: string; polygon: Polygon }>(items: T[]) =>
    items.map((item) => ({
      ...item,
      levelId: levelOf(item.levelId),
      polygon: placeRings(item.polygon),
    }));
  const placeLines = <T extends { levelId: string; line: Point2D[] }>(items: T[]) =>
    items.map((item) => ({ ...item, levelId: levelOf(item.levelId), line: item.line.map(place) }));
  const obstacles = placePolygons(added.obstacles);
  const lineObstacles = placeLines(added.lineObstacles);
  const columns = placePolygons(added.columns);
  const holes = placePolygons(added.holes);
  const ramps = placePolygons(added.ramps);
  const stairs = placeLines(added.stairs);
  // Escalators are ramps between two floors. Routes take them like stairs.
  for (const ramp of ramps) {
    if (isFloor.has(ramp.levelId)) continue;
    stairs.push({
      id: rampLineId(ramp.id),
      levelId: ramp.levelId,
      line: rampLine(ramp.polygon[0]!),
    });
  }

  // Floors: the model's, bounding boxes where the overlay says so, then outlines around
  // whatever c3nav shows elsewhere. In-between levels keep the converter's outlines.
  let floors = [...base.floors];
  for (const { space: from, clip } of overlay.floors) {
    const space = added.spaces.find((s) => s.slug === from);
    const bounds = space && places.get(space.id)?.bounds;
    if (!space || !bounds) {
      warnings.push(`c3nav gives no bounds for ${from}: no floor there`);
      continue;
    }
    const [[x0, y0], [x1, y1]] = bounds;
    const corners: Point2D[] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    const box = corners.map(place);
    const levelId = levelOf(space.levelId);
    let polygon: Polygon = [box];
    const own = bySlug.get(overlay.spaces[from] ?? '');
    if (own?.polygon) {
      const outline = JSON.stringify(own.polygon);
      floors = floors.filter(
        (floor) => floor.levelId !== levelId || JSON.stringify(floor.polygon) !== outline,
      );
      if (clip) polygon = [clipToConvex(own.polygon[0]!, box)];
      if (polygon[0]!.length < 3) throw new Error(`c3nav overlay: ${from} lies outside its hall`);
      own.polygon = polygon;
    }
    floors.push({ id: `c3nav:floor:${from}`, levelId, polygon, synthetic: true });
  }
  // Fences and the like outdoors do not make a floor; c3nav's holes are where there is none.
  const outdoors = new Set(raw.spaces.filter((space) => space.outside).map((space) => space.id));
  const fences = new Set(
    raw.lineobstacles
      .filter((line) => outdoors.has(line.space))
      .map((line) => `c3nav:lineobstacle:${line.id}`),
  );
  for (const level of levels.filter((l) => l.kind === 'floor')) {
    const on = <T extends { levelId: string }>(items: T[]) =>
      items.filter((item) => item.levelId === level.id);
    const known = on(floors);
    const paths: Point2D[][] = [
      ...on([...areas, ...obstacles, ...columns, ...ramps]).map((f) => f.polygon[0]!),
      ...on([...stairs, ...lineObstacles])
        .filter((f) => !fences.has(f.id))
        .map((f) => f.line),
      ...on([...pois, ...toilets]).map((poi) => [poi.position]),
      ...on(spaces).flatMap(({ point, outside }): Point2D[][] =>
        point && !outside ? [around(point, ROOM_MARGIN)] : [],
      ),
    ];
    const uncovered = paths.filter((path) =>
      path.some((point) =>
        known.every((floor) => distanceToPolygon(point, floor.polygon) > FLOOR_TOLERANCE),
      ),
    );
    // Halls and what lies between them touch in c3nav, but not to the centimetre here.
    const joints = uncovered.flatMap((path) =>
      samplePolyline(path, 2).flatMap((point) =>
        known.flatMap((floor) => {
          if (pointInPolygon(point, floor.polygon)) return [];
          const near = nearestInside(point, floor.polygon[0]!);
          return near.distance <= JOIN_DISTANCE ? [[near.point]] : [];
        }),
      ),
    );
    const options = known.length > 0 ? {} : { cellSize: SPARSE_CELL_SIZE };
    const outlines = synthesizeFloors([...uncovered, ...joints], {
      ...defaultSyntheticFloorOptions,
      ...options,
    });
    outlines.forEach((polygon, index) => {
      floors.push({
        id: `c3nav:floor:${level.id}:${index}`,
        levelId: level.id,
        polygon,
        synthetic: true,
      });
    });
  }
  // Escalators and staircases become slopes. What is left on the levels between
  // floors keeps an outline to stand on.
  const spaceOfStair = new Map(
    raw.stairs.map((stair) => [`c3nav:stair:${stair.id}`, `c3nav:${stair.space}`]),
  );
  const slopes = buildFlights({
    levels,
    floors,
    holes,
    ramps,
    stairs: stairs.map((stair) => {
      const staircase = spaceOfStair.get(stair.id);
      return staircase ? { ...stair, staircase } : stair;
    }),
    obstacles,
    lineObstacles,
    staircases: Object.fromEntries(
      Object.entries(overlay.staircases ?? {}).map(([id, { up, first }]) => [
        `c3nav:${id}`,
        first ? { up, first } : { up },
      ]),
    ),
    up: Object.fromEntries(
      Object.entries(overlay.escalatorsUp ?? {}).map(([id, up]) => [`c3nav:ramp:${id}`, up]),
    ),
  });
  warnings.push(...slopes.warnings);
  const flightLevels = new Set(slopes.flights.map((flight) => flight.levelId));
  const left = <T extends { id: string }>(items: T[]) =>
    items.filter((item) => !slopes.replaced.has(item.id));
  for (const floor of added.floors) {
    const levelId = levelOf(floor.levelId);
    if (!isFloor.has(levelId) && !flightLevels.has(levelId)) {
      floors.push({ ...floor, levelId, polygon: placeRings(floor.polygon) });
    }
  }
  for (const levelId of flightLevels) {
    const on = <T extends { levelId: string }>(items: T[]) =>
      items.filter((item) => item.levelId === levelId);
    const paths = [
      ...on([...areas, ...left(obstacles), ...columns, ...left(ramps)]).map((f) => f.polygon[0]!),
      ...on([...stairs, ...left(lineObstacles)])
        .filter((f) => !slopes.flightOfStair.has(f.id))
        .map((f) => f.line),
    ];
    synthesizeFloors(paths, defaultSyntheticFloorOptions).forEach((polygon, index) => {
      floors.push({ id: `c3nav:floor:${levelId}:${index}`, levelId, polygon, synthetic: true });
    });
  }
  const stairsDrawn = stairs.map((stair) => {
    const flightId = slopes.flightOfStair.get(stair.id);
    return flightId ? { ...stair, flightId } : stair;
  });

  // The open air over a hall is a hole too, next to the floor and not in it: nothing to draw.
  const openings = holes.filter((hole) =>
    floors.some(
      (floor) =>
        floor.levelId === hole.levelId &&
        pointInPolygon(ringCentroid(hole.polygon[0]!), floor.polygon),
    ),
  );

  const known = new Set([
    ...baseSpaces.map((space) => space.id),
    ...[...spaces, ...toilets, ...areas, ...pois].map((location) => location.id),
  ]);
  const resolve = (id: string) => locationIds.get(id) ?? id;
  for (const [alias, target] of Object.entries(added.aliases)) {
    if (known.has(resolve(target))) aliases[alias] = resolve(target);
  }

  // Hall names as c3nav shows them; it leaves out halls that one area fills.
  const labels = added.labels.flatMap((label) =>
    known.has(resolve(label.locationId))
      ? [
          {
            ...label,
            locationId: resolve(label.locationId),
            levelId: levelOf(label.levelId),
            point: place(label.point),
          },
        ]
      : [],
  );
  const labelled = new Set(labels.map((label) => label.locationId));
  labels.unshift(
    ...base.labels
      .filter((label) => !labelled.has(label.locationId))
      .map((label) => ({ ...label, maxZoom: Math.min(label.maxZoom, HALL_LABEL_MAX_ZOOM) })),
  );

  const elevators = added.elevators.map((elevator) => ({
    ...elevator,
    stops: elevator.stops.map(({ locationId, ...stop }) => ({
      levelId: levelOf(stop.levelId),
      point: place(stop.point),
      ...(locationId && known.has(resolve(locationId)) ? { locationId: resolve(locationId) } : {}),
    })),
  }));

  const model: VenueModel = {
    ...base,
    source: {
      ...base.source,
      overlays: [
        {
          kind: 'c3nav',
          instance: meta.instance,
          fetchedAt: meta.fetchedAt,
          attribution: overlay.attribution,
          permission: overlay.permission,
        },
      ],
      notes: [
        ...base.source.notes,
        'On top of the outlines: areas, points of interest, obstacles, stairs, elevators, labels and the floors elsewhere come from c3nav (see `overlays`), not from OpenStreetMap.',
        'Elevators are inferred from c3nav’s public location list and unconfirmed. Escalators count as stairs; fire escapes are left out.',
      ],
    },
    levels,
    floors,
    spaces: [...baseSpaces, ...spaces],
    areas: [...base.areas, ...areas],
    obstacles: [...base.obstacles, ...left(obstacles)],
    lineObstacles: [...base.lineObstacles, ...left(lineObstacles)],
    columns: [...base.columns, ...columns],
    holes: [...base.holes, ...openings],
    ramps: [...base.ramps, ...left(ramps)],
    stairs: [...base.stairs, ...stairsDrawn],
    flights: [...(base.flights ?? []), ...slopes.flights],
    pois: [...base.pois, ...toilets, ...pois],
    elevators: [...base.elevators, ...elevators],
    labels,
    aliases,
  };
  return { model, warnings };
}
