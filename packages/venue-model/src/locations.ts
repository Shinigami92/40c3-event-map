import type { Point2D, Polygon, VenueArea, VenueModel, VenuePoi, VenueSpace } from './schema.ts';

export type VenueLocation =
  | { kind: 'space'; location: VenueSpace }
  | { kind: 'area'; location: VenueArea }
  | { kind: 'poi'; location: VenuePoi };

/** Where to show a location on the map. */
export interface LocationAnchor {
  locationId: string;
  levelId: string;
  /** A representative point, for markers and camera focus. */
  point: Point2D;
  /** Outline, if the location has public geometry. */
  polygon?: Polygon;
}

export interface AreaAtOptions {
  /** Also accept the nearest area within this many metres. Default 0. */
  maxDistance?: number;
  /** Only consider areas with a name. */
  namedOnly?: boolean;
}

export interface LocationIndex {
  get(locationId: string): VenueLocation | undefined;
  /** Resolves a location ID, a location slug or an alias (for example a Hub UUID). */
  resolve(reference: string): string | undefined;
  anchor(locationId: string): LocationAnchor | undefined;
  displayName(locationId: string): string;
  /**
   * The area at a point on a level: the smallest area containing it, otherwise the nearest
   * area within `maxDistance` metres.
   */
  areaAt(levelId: string, point: Point2D, options?: AreaAtOptions): string | undefined;
}

/** Area-weighted centroid of a ring; falls back to the vertex mean for degenerate rings. */
export function ringCentroid(ring: readonly Point2D[]): Point2D {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    const cross = x1 * y2 - x2 * y1;
    area += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(area) < 1e-9) {
    const n = ring.length;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * area), cy / (3 * area)];
}

/** Even-odd test; holes (inner rings) count as outside. */
export function pointInPolygon([x, y]: Point2D, polygon: Polygon): boolean {
  let inside = false;
  for (const ring of polygon) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]!;
      const [xj, yj] = ring[j]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Distance from a point to a polygon's outline, or 0 if the point is inside. */
export function distanceToPolygon(point: Point2D, polygon: Polygon): number {
  if (pointInPolygon(point, polygon)) return 0;
  let best = Infinity;
  for (const ring of polygon) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      best = Math.min(best, distanceToSegment(point, ring[j]!, ring[i]!));
    }
  }
  return best;
}

function distanceToSegment([px, py]: Point2D, [ax, ay]: Point2D, [bx, by]: Point2D): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function ringArea(ring: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

/**
 * How far a place reaches from its anchor, in metres: the distance to its farthest corner.
 * Undefined for places without an outline.
 */
export function anchorRadius({ point, polygon }: LocationAnchor): number | undefined {
  if (!polygon) return undefined;
  return Math.max(...polygon[0]!.map(([x, y]) => Math.hypot(x - point[0], y - point[1])));
}

function boundsCenter(points: readonly Point2D[]): Point2D {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

export function buildLocationIndex(model: VenueModel): LocationIndex {
  const locations = new Map<string, VenueLocation>();
  for (const space of model.spaces) locations.set(space.id, { kind: 'space', location: space });
  for (const area of model.areas) locations.set(area.id, { kind: 'area', location: area });
  for (const poi of model.pois) locations.set(poi.id, { kind: 'poi', location: poi });

  const bySlug = new Map<string, string>();
  for (const { location } of locations.values()) {
    if (location.slug) bySlug.set(location.slug, location.id);
  }

  const anchors = new Map<string, LocationAnchor | undefined>();
  const computeAnchor = (id: string): LocationAnchor | undefined => {
    const entry = locations.get(id);
    if (!entry) return undefined;
    const { kind, location } = entry;
    if (kind === 'poi')
      return { locationId: id, levelId: location.levelId, point: location.position };
    if (location.polygon) {
      return {
        locationId: id,
        levelId: location.levelId,
        point: ringCentroid(location.polygon[0]!),
        polygon: location.polygon,
      };
    }
    // Spaces without public geometry: their representative point, else the features inside.
    if (kind === 'space' && location.point) {
      return { locationId: id, levelId: location.levelId, point: location.point };
    }
    const points = [
      ...model.areas.filter((a) => a.spaceId === id).flatMap((a) => a.polygon[0]!),
      ...model.pois.filter((p) => p.spaceId === id).map((p) => p.position),
    ];
    if (points.length === 0) return undefined;
    return { locationId: id, levelId: location.levelId, point: boundsCenter(points) };
  };

  return {
    get: (id) => locations.get(id),
    resolve: (reference) =>
      locations.has(reference) ? reference : (bySlug.get(reference) ?? model.aliases[reference]),
    anchor(id) {
      if (!anchors.has(id)) anchors.set(id, computeAnchor(id));
      return anchors.get(id);
    },
    areaAt(levelId, point, { maxDistance = 0, namedOnly = false } = {}) {
      const candidates = model.areas.filter(
        (area) => area.levelId === levelId && (!namedOnly || area.name),
      );
      const containing = candidates
        .filter((area) => pointInPolygon(point, area.polygon))
        .sort((a, b) => ringArea(a.polygon[0]!) - ringArea(b.polygon[0]!));
      if (containing[0]) return containing[0].id;
      if (maxDistance <= 0) return undefined;
      let nearest: { id: string; distance: number } | undefined;
      for (const area of candidates) {
        const distance = distanceToPolygon(point, area.polygon);
        if (distance <= maxDistance && (!nearest || distance < nearest.distance)) {
          nearest = { id: area.id, distance };
        }
      }
      return nearest?.id;
    },
    displayName(id) {
      const entry = locations.get(id);
      const location = entry?.location;
      const group = entry && entry.kind !== 'space' ? entry.location.groups[0] : undefined;
      return location?.name ?? group ?? location?.slug ?? id;
    },
  };
}

/** A location found by `searchLocations`. */
export interface LocationMatch {
  locationId: string;
  kind: VenueLocation['kind'];
  /** The name to show: its own, otherwise its first group. */
  name: string;
  /** What kind of place it is: its first group, if it has a name of its own as well. */
  group: string | undefined;
  levelId: string;
}

/**
 * Locations matching a search, best first. Every word of the query must occur in the name, a
 * group or the slug. Names that start with the query come first (the query as whole words before
 * the start of a longer word), then names in which every word starts a word, then names that
 * contain the words, then matches by group or slug alone; within a rank shorter names come first. Locations with neither a name nor a group are left out, and
 * of several with the same name on one level the first stays (rooms before areas before points).
 */
export function searchLocations(model: VenueModel, query: string, limit = 30): LocationMatch[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const phrase = terms.join(' ');
  const seen = new Set<string>();
  const ranked: { match: LocationMatch; rank: number }[] = [];
  for (const { groups, slug, ...match } of namedLocations(model)) {
    const name = match.name.toLocaleLowerCase();
    const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    let rank: number;
    if (name.startsWith(phrase)) {
      // "hall 1" means Hall 1 and its parts before Hall 10.
      const next = name.charAt(phrase.length);
      rank = next === '' || !/[\p{L}\p{N}]/u.test(next) ? 0 : 1;
    } else if (terms.every((term) => words.some((word) => word.startsWith(term)))) rank = 2;
    else if (terms.every((term) => name.includes(term))) rank = 3;
    else {
      const haystack = [name, ...groups, slug ?? ''].join(' ').toLocaleLowerCase();
      if (!terms.every((term) => haystack.includes(term))) continue;
      rank = 4;
    }
    const key = `${name}\n${match.levelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranked.push({ match, rank });
  }
  return ranked
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.match.name.length - b.match.name.length ||
        a.match.name.localeCompare(b.match.name),
    )
    .slice(0, limit)
    .map(({ match }) => match);
}

/**
 * Named places by distance from a point on one floor, nearest first; of places at the same
 * distance (the point is inside them) the smaller comes first. `onFloor` says which levels
 * belong to the floor.
 */
export function nearbyLocations(
  model: VenueModel,
  index: LocationIndex,
  onFloor: (levelId: string) => boolean,
  point: Point2D,
  limit = 10,
): LocationMatch[] {
  const seen = new Set<string>();
  const found: { match: LocationMatch; distance: number; radius: number }[] = [];
  for (const { groups: _, slug: __, ...match } of namedLocations(model)) {
    if (!onFloor(match.levelId)) continue;
    const anchor = index.anchor(match.locationId);
    if (!anchor) continue;
    const distance = anchor.polygon
      ? distanceToPolygon(point, anchor.polygon)
      : Math.hypot(anchor.point[0] - point[0], anchor.point[1] - point[1]);
    found.push({ match, distance, radius: anchorRadius(anchor) ?? 0 });
  }
  return found
    .sort((a, b) => a.distance - b.distance || a.radius - b.radius)
    .filter(({ match }) => {
      const name = match.name.toLocaleLowerCase();
      return !seen.has(name) && seen.add(name);
    })
    .slice(0, limit)
    .map(({ match }) => match);
}

/** Every location that can be shown by a name: its own or its first group. */
function namedLocations(model: VenueModel) {
  return [
    ...model.spaces.map((l) => ({ kind: 'space' as const, ...named(l) })),
    ...model.areas.map((l) => ({ kind: 'area' as const, ...named(l) })),
    ...model.pois.map((l) => ({ kind: 'poi' as const, ...named(l) })),
  ].filter((l) => l.name);
}

function named(location: VenueSpace | VenueArea | VenuePoi) {
  const groups = 'groups' in location ? location.groups : [];
  return {
    locationId: location.id,
    name: location.name ?? groups[0] ?? '',
    group: location.name ? groups[0] : undefined,
    levelId: location.levelId,
    groups,
    slug: location.slug,
  };
}
