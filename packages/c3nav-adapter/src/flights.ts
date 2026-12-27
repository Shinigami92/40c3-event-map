import {
  pointInPolygon,
  type Point2D,
  type Polygon,
  type VenueFlight,
  type VenueLevel,
} from '@event-map/venue-model';

/*
 * Escalators and the stairs beside them, as slopes. c3nav draws both flat, on a level between
 * two floors, and does not say which end is up. The floor above does: a slab can only cover
 * the low end, where there is still headroom, and at the high end its floor begins.
 */

type Feature = { id: string; levelId: string };
type Shape = Feature & { polygon: Polygon };
type Line = Feature & { line: Point2D[] };

/** Where an escalator goes up to, for one the openings do not tell. */
export type UpTowards = 'north' | 'east' | 'south' | 'west';

export interface FlightInput {
  levels: readonly VenueLevel[];
  floors: readonly Shape[];
  holes: readonly Shape[];
  /** Escalators: ramps on a level between two floors. */
  ramps: readonly Shape[];
  /** Steps of staircases, one line each; the lines of the ramps themselves may be among them. */
  stairs: readonly Line[];
  /** Handrails, among others. */
  obstacles: readonly Shape[];
  /** By ramp ID; wins over what the openings say. */
  up?: Readonly<Record<string, UpTowards>>;
}

export interface FlightResult {
  flights: VenueFlight[];
  /** Ramps and handrails that a flight stands for now. */
  replaced: Set<string>;
  /** Step line → the flight that draws it. */
  flightOfStair: Map<string, string>;
  warnings: string[];
}

/** How much more of one end a slab has to cover to call that end the low one (metres). */
const COVERED = 1;
/** How much closer the floor has to begin at one end to call that end the high one (metres). */
const CLOSER = 3;
/** How far to look for the floor beyond an end (metres). */
const LOOK = 15;
/** A staircase beside an escalator is this far from its middle at most (metres). */
const BESIDE = 8;
/** Fewer step lines than this are not a staircase between two floors. */
const MIN_STEPS = 10;
const STEP = 0.1;

const round = (value: number) => Math.round(value * 100) / 100;
const COMPASS: Record<UpTowards, Point2D> = {
  north: [0, 1],
  east: [1, 0],
  south: [0, -1],
  west: [-1, 0],
};

/** The stair that stands for a ramp in the routing graph. */
export const rampLineId = (rampId: string) => `${rampId}:line`;

/** The middle axis of a ramp along its longest edge, and its width. */
export function rampAxis(ring: readonly Point2D[]): { a: Point2D; b: Point2D; width: number } {
  let along: Point2D = [1, 0];
  let longest = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (length <= longest) return;
    longest = length;
    along = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
  });
  const range = (values: number[]) => [Math.min(...values), Math.max(...values)] as const;
  const [from, to] = range(ring.map(([x, y]) => x * along[0] + y * along[1]));
  const [left, right] = range(ring.map(([x, y]) => y * along[0] - x * along[1]));
  const across = (left + right) / 2;
  const at = (t: number): Point2D => [
    t * along[0] - across * along[1],
    t * along[1] + across * along[0],
  ];
  return { a: at(from), b: at(to), width: right - left };
}

/** Coordinates along and across (to the left) an axis from `from` to `to`. */
function frame(from: Point2D, to: Point2D) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const u: Point2D = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
  return {
    length,
    u,
    of: ([x, y]: Point2D) => ({
      along: (x - from[0]) * u[0] + (y - from[1]) * u[1],
      across: (y - from[1]) * u[0] - (x - from[0]) * u[1],
    }),
    at: (along: number, across = 0): Point2D => [
      round(from[0] + along * u[0] - across * u[1]),
      round(from[1] + along * u[1] + across * u[0]),
    ],
  };
}

export function buildFlights(input: FlightInput): FlightResult {
  const result: FlightResult = {
    flights: [],
    replaced: new Set(),
    flightOfStair: new Map(),
    warnings: [],
  };
  const floorLevels = input.levels
    .filter((level) => level.kind === 'floor')
    .sort((a, b) => a.baseAltitude - b.baseAltitude);

  for (const ramp of input.ramps) {
    const level = input.levels.find((l) => l.id === ramp.levelId);
    if (!level || level.kind !== 'intermediate') continue;
    const lower = floorLevels.find((l) => l.id === level.onTopOf);
    const upper = floorLevels.find((l) => l.baseAltitude > level.baseAltitude);
    if (!lower || !upper) continue;

    const { a, b, width } = rampAxis(ramp.polygon[0]!);
    const axis = frame(a, b);
    const on = <T extends Feature>(items: readonly T[], id: string) =>
      items.filter((item) => item.levelId === id);
    const slabs = on(input.floors, upper.id);
    const openings = on(input.holes, upper.id);
    const hasFloor = (point: Point2D) =>
      slabs.some((slab) => pointInPolygon(point, slab.polygon)) &&
      !openings.some((hole) => pointInPolygon(point, hole.polygon));
    /** Metres from `start` in steps of `STEP` for as long as `test` holds. */
    const run = (
      start: number,
      direction: 1 | -1,
      limit: number,
      test: (p: Point2D) => boolean,
    ) => {
      let distance = 0;
      while (distance < limit && test(axis.at(start + direction * distance))) distance += STEP;
      return distance;
    };
    const covered = [run(0, 1, axis.length, hasFloor), run(axis.length, -1, axis.length, hasFloor)];
    const gap = [
      run(0, -1, LOOK, (p) => !hasFloor(p)),
      run(axis.length, 1, LOOK, (p) => !hasFloor(p)),
    ];
    const told = input.up?.[ramp.id];
    let upToB: boolean;
    if (told) {
      upToB = axis.u[0] * COMPASS[told][0] + axis.u[1] * COMPASS[told][1] > 0;
    } else if (Math.abs(covered[0]! - covered[1]!) >= COVERED) {
      upToB = covered[0]! > covered[1]!;
    } else {
      upToB = gap[1]! < gap[0]!;
      if (Math.abs(gap[0]! - gap[1]!) < CLOSER) {
        result.warnings.push(
          `${ramp.id}: the floor above does not tell which end is up; taking ${axis
            .at(upToB ? axis.length : 0)
            .join(', ')}`,
        );
      }
    }

    const [from, to] = upToB ? [a, b] : [b, a];
    const up = frame(from, to);
    const heights = {
      bottom: round(lower.baseAltitude - level.baseAltitude),
      top: round(upper.baseAltitude - level.baseAltitude),
    };
    /** Handrails: everything within the width of the flight, a little over its ends. */
    const takeRails = (across: number, flightWidth: number) => {
      for (const obstacle of on(input.obstacles, level.id)) {
        const inside = obstacle.polygon[0]!.every((point) => {
          const p = up.of(point);
          return (
            Math.abs(p.across - across) <= flightWidth / 2 + 0.6 &&
            p.along >= -3 &&
            p.along <= up.length + 3
          );
        });
        if (inside) result.replaced.add(obstacle.id);
      }
    };
    result.flights.push({
      id: `${ramp.id}:flight`,
      levelId: level.id,
      kind: 'escalator',
      from: up.at(0),
      to: up.at(up.length),
      width: round(width),
      ...heights,
    });
    result.replaced.add(ramp.id);
    result.flightOfStair.set(rampLineId(ramp.id), `${ramp.id}:flight`);
    takeRails(0, width);

    // The staircase beside it goes the same way: its steps are lines across the direction.
    const steps = on(input.stairs, level.id).flatMap((stair) => {
      const [p, q] = [up.of(stair.line[0]!), up.of(stair.line.at(-1)!)];
      const length = Math.hypot(q.along - p.along, q.across - p.across);
      const [along, across] = [(p.along + q.along) / 2, (p.across + q.across) / 2];
      const crosswise = Math.abs(q.along - p.along) < 0.2 * length;
      const beside = Math.abs(across) > width / 2 && Math.abs(across) <= BESIDE;
      if (!crosswise || !beside || along < -2 || along > up.length + 2) return [];
      return [{ id: stair.id, along, across, length }];
    });
    steps.sort((s, t) => s.along - t.along);
    const middle = steps[steps.length >> 1];
    if (!middle || steps.length < MIN_STEPS) continue;
    if (steps.some((step) => Math.abs(step.across - middle.across) > 0.5)) continue;
    if (steps.some((step) => result.flightOfStair.has(step.id))) continue;
    const first = steps[0]!.along;
    const id = `${ramp.id}:stairs`;
    result.flights.push({
      id,
      levelId: level.id,
      kind: 'stairs',
      from: up.at(first, middle.across),
      to: up.at(steps.at(-1)!.along, middle.across),
      width: round(middle.length),
      ...heights,
      steps: steps.map((step) => round(step.along - first)),
    });
    for (const step of steps) result.flightOfStair.set(step.id, id);
    takeRails(middle.across, middle.length);
  }
  return result;
}
