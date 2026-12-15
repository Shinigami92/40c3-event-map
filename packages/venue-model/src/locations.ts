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

export interface LocationIndex {
  get(locationId: string): VenueLocation | undefined;
  /** Resolves a location ID, a location slug or an alias (for example a Hub UUID). */
  resolve(reference: string): string | undefined;
  anchor(locationId: string): LocationAnchor | undefined;
  displayName(locationId: string): string;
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
    // Spaces without public geometry: use the features inside them.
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
    displayName(id) {
      const location = locations.get(id)?.location;
      return location?.name ?? location?.slug ?? id;
    },
  };
}
