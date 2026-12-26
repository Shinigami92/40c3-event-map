import {
  distanceToPolygon,
  type Point2D,
  ringCentroid,
  type VenueArea,
  type VenueLevel,
  type VenueLineObstacle,
  type VenueModel,
  type VenueObstacle,
  type VenuePoi,
  type VenuePolygonFeature,
} from '@event-map/venue-model';
import { z } from 'zod';

/*
 * Hall details drawn by hand (`events/<id>/halls/<drawing>.json`, docs/VENUE-DATA.md, "Hall
 * details"): simplified walls with their gates and exits, columns, service blocks and points
 * of interest, in metres in the drawing's own frame. Two points of that frame are tied to OSM
 * nodes of the hall outlines, which places the drawing on the map. One drawing may cover
 * several halls; each point of interest belongs to the hall it lies in.
 */

const slug = z.string().regex(/^[a-z0-9-]+$/);
const point = z.tuple([z.number(), z.number()]);
/** A polygon, or a rectangle `[x1, y1, x2, y2]` along the frame's axes. */
const shape = {
  polygon: z.array(point).min(3).optional(),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
};
const oneShape = (value: { polygon?: unknown; rect?: unknown }) => !value.polygon !== !value.rect;

export const hallDetailsSchema = z.object({
  description: z.string(),
  /** Names the drawing in feature ids. */
  id: slug,
  /** What the drawing covers, for the model's notes. */
  name: z.string().min(1),
  levelId: slug,
  /**
   * A level of its own that the drawing adds, such as a mezzanine: shown and found with the
   * floor it sits on (`onTopOf`), which routes lead to.
   */
  level: z
    .object({
      shortLabel: z.string(),
      name: z.string().min(1),
      onTopOf: slug,
      baseAltitude: z.number(),
      defaultHeight: z.number().positive(),
      note: z.string().optional(),
    })
    .optional(),
  /** Floor slabs of the drawing's own level. */
  floors: z.array(z.object(shape).refine(oneShape, 'give either polygon or rect')).default([]),
  /** Named rooms: spaces that can be searched for. */
  rooms: z
    .array(
      z
        .object({ name: z.string().min(1), ...shape })
        .refine(oneShape, 'give either polygon or rect'),
    )
    .default([]),
  /**
   * The frame: metres, x to the right and y up as on the drawing. Two of its points and the
   * OSM nodes they lie on; the transform keeps distances (rotation and translation, plus a
   * scale that must stay within a few per cent of 1).
   */
  anchors: z.tuple([
    z.object({ local: point, osmNode: z.number().int().positive() }),
    z.object({ local: point, osmNode: z.number().int().positive() }),
  ]),
  walls: z.array(
    z.object({
      from: point,
      to: point,
      width: z.number().positive(),
      height: z.number().positive(),
      /** Gaps in the wall, as distances from `from` along it. */
      openings: z
        .array(
          z.object({
            from: z.number().nonnegative(),
            to: z.number().positive(),
            /** `passage`: an opening to another hall or building. */
            kind: z.enum(['gate', 'door', 'emergency-exit', 'passage']),
            name: z.string().min(1).optional(),
          }),
        )
        .default([]),
    }),
  ),
  columns: z.array(z.object({ at: point, size: z.number().positive() })).default([]),
  /** Solid blocks such as service cores (toilets, stairs, offices), drawn as obstacles. */
  blocks: z
    .array(
      z
        .object({ name: z.string().optional(), ...shape, height: z.number().positive() })
        .refine(oneShape, 'give either polygon or rect'),
    )
    .default([]),
  /** Openings in the floor, such as light wells and stair openings. */
  holes: z
    .array(
      z
        .object({ name: z.string().optional(), ...shape })
        .refine(oneShape, 'give either polygon or rect'),
    )
    .default([]),
  /** Named parts of a hall, such as a lecture hall's seating. */
  areas: z
    .array(
      z
        .object({ name: z.string().min(1), groups: z.array(z.string()).min(1), ...shape })
        .refine(oneShape, 'give either polygon or rect'),
    )
    .default([]),
  pois: z
    .array(z.object({ name: z.string().min(1), groups: z.array(z.string()).min(1), at: point }))
    .default([]),
  /**
   * Stairs and elevators to another floor: `levels` names the lower and the upper floor.
   * Stairs run from `from` (at the bottom) to `to` (at the top); an elevator is at `at`.
   */
  connections: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('stairs'),
          name: z.string().min(1).optional(),
          from: point,
          to: point,
          levels: z.tuple([slug, slug]),
        }),
        z.object({
          kind: z.literal('elevator'),
          name: z.string().min(1).optional(),
          at: point,
          levels: z.tuple([slug, slug]),
        }),
      ]),
    )
    .default([]),
});
export type HallDetails = z.infer<typeof hallDetailsSchema>;

/** The largest scale error accepted between the drawing and the OSM outline. */
const MAX_SCALE_ERROR = 0.03;

/** How far outside a hall a point of interest may lie and still belong to it (metres). */
const SPACE_SNAP = 3;

const OPENING_GROUP = {
  gate: 'Gate',
  door: 'Door',
  'emergency-exit': 'Emergency exit',
  passage: 'Passage',
};

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Adds hand-drawn hall details to a model built from OSM outlines. `node` places an OSM node
 * in the model's frame. Problems are returned as warnings; a drawing with a bad frame is skipped.
 */
export function addHallDetails(
  model: VenueModel,
  halls: HallDetails[],
  node: (id: number) => Point2D | null,
): string[] {
  const warnings: string[] = [];
  for (const hall of halls) {
    const what = `hall details ${hall.id}`;
    if (hall.level && !model.levels.some((level) => level.id === hall.levelId)) {
      const floor = model.levels.find(
        (level) => level.id === hall.level!.onTopOf && level.kind === 'floor',
      );
      if (!floor) {
        warnings.push(`${what}: level ${hall.levelId} sits on unknown floor ${hall.level.onTopOf}`);
        continue;
      }
      const { note, ...level } = hall.level;
      model.levels.push({
        id: hall.levelId,
        ...level,
        kind: 'intermediate',
        order: floor.order + 0.25,
      });
      if (note) model.source.notes.push(`${level.name}: ${note}`);
    }
    if (!model.levels.some((level) => level.id === hall.levelId)) {
      warnings.push(`${what}: unknown level ${hall.levelId}`);
      continue;
    }
    const spaces = model.spaces.filter((s) => s.levelId === hall.levelId);
    /**
     * The space a point lies in, as `spaceId` for a point of interest. Gates lie on the
     * outline, so a point just outside counts for the nearest space within a few metres.
     */
    const spaceAt = (at: Point2D) => {
      let best: { id: string; distance: number } | null = null;
      for (const space of spaces) {
        if (!space.polygon) continue;
        const distance = distanceToPolygon(at, space.polygon);
        if (distance <= SPACE_SNAP && (!best || distance < best.distance)) {
          best = { id: space.id, distance };
        }
      }
      return best ? { spaceId: best.id } : {};
    };
    const [a, b] = hall.anchors;
    const [wa, wb] = [node(a.osmNode), node(b.osmNode)];
    if (!wa || !wb) {
      warnings.push(`${what}: anchor node missing`);
      continue;
    }
    const [lx, ly] = [b.local[0] - a.local[0], b.local[1] - a.local[1]];
    const [wx, wy] = [wb[0] - wa[0], wb[1] - wa[1]];
    const scale = Math.hypot(wx, wy) / Math.hypot(lx, ly);
    if (!(Math.abs(scale - 1) <= MAX_SCALE_ERROR)) {
      warnings.push(`${what}: drawing and outline differ in scale by ${round(scale)}; skipped`);
      continue;
    }
    const angle = Math.atan2(wy, wx) - Math.atan2(ly, lx);
    const [cos, sin] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
    const place = ([x, y]: Point2D): Point2D => {
      const [dx, dy] = [x - a.local[0], y - a.local[1]];
      return [round(wa[0] + cos * dx - sin * dy), round(wa[1] + sin * dx + cos * dy)];
    };
    const id = (kind: string, index: number) => `hall:${hall.id}:${kind}:${index}`;
    const on = { levelId: hall.levelId };

    const lineObstacles: VenueLineObstacle[] = [];
    const pois: VenuePoi[] = [];
    hall.walls.forEach((wall, w) => {
      const length = Math.hypot(wall.to[0] - wall.from[0], wall.to[1] - wall.from[1]);
      const along = (distance: number): Point2D => [
        wall.from[0] + ((wall.to[0] - wall.from[0]) * distance) / length,
        wall.from[1] + ((wall.to[1] - wall.from[1]) * distance) / length,
      ];
      const openings = [...wall.openings].sort((p, q) => p.from - q.from);
      let start = 0;
      openings.forEach((opening, o) => {
        if (opening.from < start || opening.to <= opening.from || opening.to > length + 0.01) {
          warnings.push(`${what}: wall ${w} opening ${o} overlaps or lies outside the wall`);
          return;
        }
        if (opening.from > start) {
          lineObstacles.push({
            id: id(`wall-${w}`, lineObstacles.length),
            ...on,
            line: [place(along(start)), place(along(opening.from))],
            width: wall.width,
            altitude: 0,
            height: wall.height,
          });
        }
        start = opening.to;
        const position = place(along((opening.from + opening.to) / 2));
        pois.push({
          id: id('opening', pois.length),
          ...on,
          ...spaceAt(position),
          ...(opening.name ? { name: opening.name } : {}),
          groups: [OPENING_GROUP[opening.kind]],
          position,
        });
      });
      if (start < length) {
        lineObstacles.push({
          id: id(`wall-${w}`, lineObstacles.length),
          ...on,
          line: [place(along(start)), place(along(length))],
          width: wall.width,
          altitude: 0,
          height: wall.height,
        });
      }
    });

    const columns: VenuePolygonFeature[] = hall.columns.map((column, c) => {
      const h = column.size / 2;
      const [x, y] = column.at;
      const ring: Point2D[] = [
        [x - h, y - h],
        [x + h, y - h],
        [x + h, y + h],
        [x - h, y + h],
        [x - h, y - h],
      ];
      return { id: id('column', c), ...on, polygon: [ring.map(place)] };
    });

    /** A closed ring on the map for a polygon or rectangle of the drawing. */
    const ringOf = (value: {
      polygon?: Point2D[] | undefined;
      rect?: [number, number, number, number] | undefined;
    }) => {
      const [x1, y1, x2, y2] = value.rect ?? [0, 0, 0, 0];
      const corners: Point2D[] = value.polygon ?? [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ];
      const ring = corners.map(place);
      return [...ring, ring[0]!];
    };
    const obstacles: VenueObstacle[] = hall.blocks.map((block, k) => ({
      id: id('block', k),
      ...on,
      polygon: [ringOf(block)],
      altitude: 0,
      height: block.height,
    }));
    const holes: VenuePolygonFeature[] = hall.holes.map((hole, k) => ({
      id: id('hole', k),
      ...on,
      polygon: [ringOf(hole)],
    }));
    const areas: VenueArea[] = hall.areas.map((area, k) => {
      const polygon = [ringOf(area)];
      return {
        id: id('area', k),
        ...on,
        ...spaceAt(ringCentroid(polygon[0]!)),
        name: area.name,
        groups: area.groups,
        polygon,
      };
    });

    hall.pois.forEach((poi) => {
      const position = place(poi.at);
      pois.push({
        id: id('poi', pois.length),
        ...on,
        ...spaceAt(position),
        name: poi.name,
        groups: poi.groups,
        position,
      });
    });

    model.source.notes.push(
      `${hall.name}: walls, gates, columns and service blocks drawn by hand from the venue's plan, simplified.`,
    );
    for (const [c, connection] of hall.connections.entries()) {
      const [lower, upper] = connection.levels.map((levelId) =>
        model.levels.find((level) => level.id === levelId && level.kind === 'floor'),
      );
      if (!lower || !upper || upper.baseAltitude <= lower.baseAltitude) {
        warnings.push(`${what}: connection ${c} needs a lower and an upper floor`);
        continue;
      }
      if (connection.kind === 'elevator') {
        const point = place(connection.at);
        model.elevators.push({
          id: id('elevator', c),
          name: connection.name ?? 'Elevator',
          stops: [
            { levelId: lower.id, point },
            { levelId: upper.id, point },
          ],
          // Taken from the venue's plan; whether visitors may use it is not known.
          confirmed: false,
        });
      } else {
        model.stairs.push({
          id: id('stairs', c),
          levelId: stairLevel(model, lower, upper).id,
          line: [place(connection.from), place(connection.to)],
        });
      }
    }

    hall.floors.forEach((floor, k) => {
      model.floors.push({ id: id('floor', k), ...on, polygon: [ringOf(floor)], synthetic: false });
    });
    hall.rooms.forEach((room, k) => {
      model.spaces.push({
        id: id('room', k),
        ...on,
        name: room.name,
        outside: false,
        polygon: [ringOf(room)],
      });
    });
    model.lineObstacles.push(...lineObstacles);
    model.holes.push(...holes);
    model.areas.push(...areas);
    model.columns.push(...columns);
    model.obstacles.push(...obstacles);
    model.pois.push(...pois);
  }
  return warnings;
}

/**
 * The intermediate level that stairs between two floors are drawn on, as routing expects it
 * (`packages/routing`, "intermediate"): added to the model the first time it is needed.
 */
function stairLevel(model: VenueModel, lower: VenueLevel, upper: VenueLevel): VenueLevel {
  const levelId = `${lower.id}-${upper.id}-stairs`;
  const existing = model.levels.find((level) => level.id === levelId);
  if (existing) return existing;
  const level: VenueLevel = {
    id: levelId,
    shortLabel: `${lower.shortLabel}–${upper.shortLabel}`,
    name: `Stairs ${lower.name.toLowerCase()} to ${upper.name.toLowerCase()}`,
    baseAltitude: (lower.baseAltitude + upper.baseAltitude) / 2,
    defaultHeight: lower.defaultHeight,
    kind: 'intermediate',
    onTopOf: lower.id,
    order: (lower.order + upper.order) / 2,
  };
  // At the end, not in between: friends exchange a floor as its place in this list
  // (packages/positioning, wire). What is shown goes by `order`.
  model.levels.push(level);
  return level;
}
