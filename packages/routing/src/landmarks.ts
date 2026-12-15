import {
  distanceToPolygon,
  pointInPolygon,
  type Point2D,
  type Polygon,
  type VenueModel,
} from '@event-map/venue-model';

/*
 * Named places along a route, so that steps can say "via Hall H" or "near Cloakroom". The
 * candidates are the places the map labels (curated in the venue data, with short names);
 * their outline is used where the model has one, otherwise the label point.
 */

export interface Landmark {
  locationId: string;
  name: string;
  /** The floor the place is on (intermediate levels are folded into their floor). */
  levelId: string;
  point: Point2D;
  polygon?: Polygon;
  /**
   * For a room without a public outline (a hall): the convex hull of the areas inside it.
   * Only used to tell that a walk starts or ends inside the room, which is then not named.
   */
  extent?: Polygon;
  /** Lower is more prominent: shown from further out, then larger text. */
  rank: number;
}

export interface LandmarkIndex {
  byLevel: ReadonlyMap<string, readonly Landmark[]>;
}

export interface LandmarkOptions {
  /** A path within this distance of a place's outline passes it (metres). */
  passDistance?: number;
  /** Without an outline, within this distance of the label point (metres). */
  pointDistance?: number;
  /** Places named per walk. */
  maxVia?: number;
  /** A staircase is "near" a place within this distance (metres). */
  nearDistance?: number;
}

const DEFAULTS: Required<LandmarkOptions> = {
  passDistance: 2,
  pointDistance: 5,
  maxVia: 2,
  nearDistance: 8,
};

export function buildLandmarks(model: VenueModel): LandmarkIndex {
  const floorOf = new Map<string, string>();
  for (const level of model.levels) {
    floorOf.set(level.id, level.kind === 'intermediate' ? (level.onTopOf ?? level.id) : level.id);
  }
  const outlines = new Map<string, Polygon>();
  for (const space of model.spaces) if (space.polygon) outlines.set(space.id, space.polygon);
  const members = new Map<string, Point2D[]>();
  for (const area of model.areas) {
    outlines.set(area.id, area.polygon);
    if (!area.spaceId) continue;
    const key = `${area.spaceId}@${floorOf.get(area.levelId) ?? area.levelId}`;
    let points = members.get(key);
    if (!points) members.set(key, (points = []));
    points.push(...area.polygon[0]!);
  }

  const byLevel = new Map<string, Landmark[]>();
  for (const label of model.labels) {
    const levelId = floorOf.get(label.levelId) ?? label.levelId;
    let list = byLevel.get(levelId);
    if (!list) byLevel.set(levelId, (list = []));
    const polygon = outlines.get(label.locationId);
    const hull = polygon ? undefined : convexHull(members.get(`${label.locationId}@${levelId}`));
    list.push({
      locationId: label.locationId,
      name: label.text,
      levelId,
      point: label.point,
      ...(polygon ? { polygon } : {}),
      ...(hull ? { extent: [hull] } : {}),
      rank: label.minZoom * 1000 - label.fontSize,
    });
  }
  return { byLevel };
}

function distanceTo(landmark: Landmark, point: Point2D): number {
  return landmark.polygon
    ? distanceToPolygon(point, landmark.polygon)
    : Math.hypot(point[0] - landmark.point[0], point[1] - landmark.point[1]);
}

const reach = (landmark: Landmark, o: Required<LandmarkOptions>) =>
  landmark.polygon ? o.passDistance : o.pointDistance;

/** Whether a walk starting or ending at `point` is already at the place. */
const isAt = (landmark: Landmark, point: Point2D, o: Required<LandmarkOptions>) =>
  distanceTo(landmark, point) <= reach(landmark, o) ||
  (landmark.extent !== undefined && pointInPolygon(point, landmark.extent));

/** Points along a polyline, at most `spacing` metres apart (ends included). */
function samples(points: readonly Point2D[], spacing = 1): Point2D[] {
  const result: Point2D[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / spacing));
    for (let k = 0; k < n; k++) result.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  if (points.length) result.push(points[points.length - 1]!);
  return result;
}

/**
 * The most prominent places a walk passes, in the order it passes them. Places at the start
 * or end of the walk are left out (the user is already there, or the step names the end).
 */
export function landmarksVia(
  index: LandmarkIndex,
  levelId: string,
  points: readonly Point2D[],
  options: LandmarkOptions = {},
): Landmark[] {
  const o = { ...DEFAULTS, ...options };
  const candidates = index.byLevel.get(levelId);
  if (!candidates || points.length < 2) return [];
  const along = samples(points);
  const start = points[0]!;
  const end = points[points.length - 1]!;
  const margin = Math.max(o.passDistance, o.pointDistance);
  const xs = along.map((p) => p[0]);
  const ys = along.map((p) => p[1]);
  const box = {
    minX: Math.min(...xs) - margin,
    maxX: Math.max(...xs) + margin,
    minY: Math.min(...ys) - margin,
    maxY: Math.max(...ys) + margin,
  };

  const passed: { landmark: Landmark; at: number }[] = [];
  for (const landmark of candidates) {
    if (!landmark.polygon) {
      const [x, y] = landmark.point;
      if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY) continue;
    } else if (!overlapsBox(landmark.polygon, box)) {
      continue;
    }
    if (isAt(landmark, start, o) || isAt(landmark, end, o)) continue;
    const limit = reach(landmark, o);
    const at = along.findIndex((p) => distanceTo(landmark, p) <= limit);
    if (at !== -1) passed.push({ landmark, at });
  }
  return passed
    .sort((a, b) => a.landmark.rank - b.landmark.rank || a.at - b.at)
    .slice(0, o.maxVia)
    .sort((a, b) => a.at - b.at)
    .map((p) => p.landmark);
}

/** The place at a point: the most prominent one containing it, otherwise the nearest. */
export function landmarkNear(
  index: LandmarkIndex,
  levelId: string,
  point: Point2D,
  options: LandmarkOptions = {},
): Landmark | undefined {
  const o = { ...DEFAULTS, ...options };
  let best: { landmark: Landmark; distance: number } | undefined;
  for (const landmark of index.byLevel.get(levelId) ?? []) {
    if (landmark.polygon && pointInPolygon(point, landmark.polygon)) {
      // Inside wins over nearby; among containing places, the smallest-ranked (most known).
      if (!best || best.distance > 0 || landmark.rank < best.landmark.rank) {
        best = { landmark, distance: 0 };
      }
      continue;
    }
    const distance = distanceTo(landmark, point);
    if (distance <= o.nearDistance && (!best || distance < best.distance)) {
      best = { landmark, distance };
    }
  }
  return best?.landmark;
}

function overlapsBox(
  polygon: Polygon,
  box: { minX: number; maxX: number; minY: number; maxY: number },
): boolean {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon[0]!) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return minX <= box.maxX && maxX >= box.minX && minY <= box.maxY && maxY >= box.minY;
}

/** Convex hull (monotone chain), or undefined for fewer than three distinct points. */
function convexHull(points: readonly Point2D[] | undefined): Point2D[] | undefined {
  if (!points || points.length < 3) return undefined;
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point2D[]) => {
    const hull: Point2D[] = [];
    for (const p of list) {
      while (hull.length >= 2 && cross(hull[hull.length - 2]!, hull[hull.length - 1]!, p) <= 0) {
        hull.pop();
      }
      hull.push(p);
    }
    hull.pop();
    return hull;
  };
  const hull = [...half(sorted), ...half([...sorted].reverse())];
  return hull.length >= 3 ? hull : undefined;
}
