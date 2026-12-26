import type {
  Compass,
  Point2D,
  Polygon,
  VenueArea,
  VenueFloor,
  VenueLabel,
  VenueModel,
  VenuePoi,
  VenueSpace,
} from '@event-map/venue-model';
import type { VenueFacts } from './facts.ts';
import type { OsmBundle } from './osm.ts';
import { localProjection } from './project.ts';

/*
 * Builds a venue model from OSM outlines and hand-recorded facts (docs/VENUE-DATA.md,
 * "40C3 outline model"). Every hall is a space on each of its levels, outlined by its OSM
 * building; connectors only add walkable floor. There are no walls, doors, stairs or
 * elevators, so all floors are flagged synthetic.
 */

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

export interface ConvertOptions {
  venueId: string;
  /** Where north is (the event's `compass`); OSM models are north-up, so only the declination. */
  compass?: Compass;
}

export interface ConvertResult {
  model: VenueModel;
  warnings: string[];
}

/** Area-weighted centroid of a ring (falls back to the vertex mean for degenerate rings). */
export function ringCentroid(ring: Point2D[]): Point2D {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[i + 1]!;
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area) < 1e-9) {
    const n = ring.length;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  return [round(cx / (3 * area)), round(cy / (3 * area))];
}

export function convertOsmVenue(
  facts: VenueFacts,
  osm: OsmBundle,
  options: ConvertOptions,
): ConvertResult {
  const warnings: string[] = [];
  const { toLocal } = localProjection(facts.origin);
  const nodes = new Map(osm.nodes.map((node) => [node.id, node]));
  const ways = new Map(osm.ways.map((way) => [way.id, way]));
  const levelIds = new Set(facts.levels.map((level) => level.id));

  const outline = (wayId: number, what: string): Polygon | null => {
    const way = ways.get(wayId);
    if (!way) {
      warnings.push(`${what}: OSM way ${wayId} is missing`);
      return null;
    }
    if (way.nodes[0] !== way.nodes.at(-1) || way.nodes.length < 4) {
      warnings.push(`${what}: OSM way ${wayId} is not a closed outline`);
      return null;
    }
    const ring: Point2D[] = [];
    for (const id of way.nodes) {
      const node = nodes.get(id);
      if (!node) {
        warnings.push(`${what}: node ${id} of OSM way ${wayId} is missing`);
        return null;
      }
      ring.push(toLocal(node.lat, node.lon));
    }
    return [ring];
  };

  const knownLevels = (levels: string[], what: string) =>
    levels.filter((level) => {
      if (levelIds.has(level)) return true;
      warnings.push(`${what}: unknown level ${level}`);
      return false;
    });

  const floors: VenueFloor[] = [];
  const spaces: VenueSpace[] = [];
  const labels: VenueLabel[] = [];
  const firstLevel = facts.levels[0]!.id;

  for (const hall of facts.halls) {
    const polygon = outline(hall.osmWay, hall.name);
    if (!polygon) continue;
    const levels = knownLevels(hall.levels, hall.name);
    for (const levelId of levels) {
      const level = facts.levels.find((l) => l.id === levelId)!;
      // The ground level keeps the plain slug, so that "hall-a4" names the hall.
      const slug = levelId === firstLevel ? hall.id : `${hall.id}-${levelId}`;
      const id = `messe:${slug}`;
      floors.push({ id: `messe:floor:${slug}`, levelId, polygon, synthetic: true });
      spaces.push({
        id,
        levelId,
        name: levels.length > 1 ? `${hall.name} (${level.name.toLowerCase()})` : hall.name,
        slug,
        outside: false,
        polygon,
      });
      labels.push({
        locationId: id,
        levelId,
        point: ringCentroid(polygon[0]!),
        text: hall.name,
        minZoom: -1,
        maxZoom: 6,
        fontSize: 18,
      });
    }
  }

  for (const connector of facts.connectors) {
    const polygon = outline(connector.osmWay, connector.id);
    if (!polygon) continue;
    for (const levelId of knownLevels(connector.levels, connector.id)) {
      floors.push({
        id: `messe:floor:${connector.id}-${levelId}`,
        levelId,
        polygon,
        synthetic: true,
      });
    }
  }

  const pois: VenuePoi[] = [];
  for (const entrance of facts.entrances) {
    const node = nodes.get(entrance.osmNode);
    if (!node) {
      warnings.push(`${entrance.name}: OSM node ${entrance.osmNode} is missing`);
      continue;
    }
    pois.push({
      id: `messe:${entrance.id}`,
      levelId: firstLevel,
      name: entrance.name,
      slug: entrance.id,
      groups: ['Entrance'],
      position: toLocal(node.lat, node.lon),
    });
  }

  const areas: VenueArea[] = [];
  const model: VenueModel = {
    schemaVersion: 1,
    id: options.venueId,
    name: facts.name,
    source: {
      kind: 'osm',
      fetchedAt: osm.fetchedAt,
      license: 'ODbL-1.0',
      attribution: OSM_ATTRIBUTION,
      origin: facts.origin,
      notes: [
        'Building outlines from OpenStreetMap (ODbL 1.0); names, levels and heights recorded by hand from public facts.',
        'The outlines have no walls, doors, stairs or elevators; floors made from them are flagged synthetic.',
        ...facts.levels.flatMap((level) => (level.note ? [`${level.name}: ${level.note}`] : [])),
        ...facts.missing,
      ],
    },
    levels: facts.levels.map((level, order) => ({
      id: level.id,
      shortLabel: level.shortLabel,
      name: level.name,
      baseAltitude: level.baseAltitude,
      defaultHeight: level.defaultHeight,
      kind: 'floor',
      order,
    })),
    floors,
    spaces,
    areas,
    obstacles: [],
    lineObstacles: [],
    columns: [],
    holes: [],
    ramps: [],
    stairs: [],
    pois,
    elevators: [],
    labels,
    aliases: {},
    ...(options.compass ? { compass: options.compass } : {}),
  };
  return { model, warnings };
}
