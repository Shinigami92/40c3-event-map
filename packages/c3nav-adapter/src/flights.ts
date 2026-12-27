import {
  pointInPolygon,
  type Point2D,
  type Polygon,
  type VenueFlight,
  type VenueLevel,
} from '@event-map/venue-model';

/*
 * Escalators and staircases, as slopes. c3nav draws both flat, on a level between two floors,
 * and does not say which end is up. For an escalator and the stairs beside it the floor above
 * does: a slab can only cover the low end, where there is still headroom, and at the high end
 * its floor begins. Staircases on their own turn halfway, and nothing in the data tells which
 * of their two flights is the lower one: the overlay file does (`StaircaseHint`).
 */

type Feature = { id: string; levelId: string };
type Shape = Feature & { polygon: Polygon };
type Line = Feature & { line: Point2D[] };
type Stair = Line & {
  /** The staircase it is a step of, where the source groups them (a space of c3nav). */
  staircase?: string;
};

/** Where an escalator goes up to, for one the openings do not tell. */
export type UpTowards = 'north' | 'east' | 'south' | 'west';

/** How to climb a staircase that has no escalator beside it. */
export interface StaircaseHint {
  /** Where the first flight goes up to. */
  up: UpTowards;
  /** Two flights side by side with a landing: on which side the first one is. */
  first?: UpTowards;
}

export interface FlightInput {
  levels: readonly VenueLevel[];
  floors: readonly Shape[];
  holes: readonly Shape[];
  /** Escalators: ramps on a level between two floors. */
  ramps: readonly Shape[];
  /** Steps of staircases, one line each; the lines of the ramps themselves may be among them. */
  stairs: readonly Stair[];
  /** Handrails, among others. */
  obstacles: readonly Shape[];
  /** Handrails of staircases on their own. */
  lineObstacles?: readonly Line[];
  /** By ramp ID; wins over what the openings say. */
  up?: Readonly<Record<string, UpTowards>>;
  /** By `staircase` of the steps. Without one a staircase stays a set of lines. */
  staircases?: Readonly<Record<string, StaircaseHint>>;
}

export interface FlightResult {
  flights: VenueFlight[];
  /** Ramps and handrails that a flight draws now. */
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
/** Steps whose middles are this close across the direction are of one flight (metres). */
const SAME_LANE = 0.6;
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
  buildStaircases(input, floorLevels, result);
  return result;
}

/** Staircases without an escalator: one straight flight, or two side by side with a landing. */
function buildStaircases(
  input: FlightInput,
  floorLevels: readonly VenueLevel[],
  result: FlightResult,
) {
  const groups = new Map<string, Stair[]>();
  for (const stair of input.stairs) {
    const level = input.levels.find((l) => l.id === stair.levelId);
    if (!stair.staircase || level?.kind !== 'intermediate') continue;
    if (result.flightOfStair.has(stair.id)) continue;
    groups.set(stair.staircase, [...(groups.get(stair.staircase) ?? []), stair]);
  }
  for (const id of Object.keys(input.staircases ?? {})) {
    if (!groups.has(id)) result.warnings.push(`${id}: no staircase of that name any more`);
  }

  for (const [id, stairs] of groups) {
    if (stairs.length < MIN_STEPS) continue;
    const level = input.levels.find((l) => l.id === stairs[0]!.levelId)!;
    const lower = floorLevels.find((l) => l.id === level.onTopOf);
    const upper = floorLevels.find((l) => l.baseAltitude > level.baseAltitude);
    if (!lower || !upper) continue;
    const hint = input.staircases?.[id];
    if (!hint) {
      result.warnings.push(`${id}: a staircase the overlay does not say how to climb; not drawn`);
      continue;
    }

    // Along the first flight, going up: across the first step, towards where the hint says.
    const [p, q] = [stairs[0]!.line[0]!, stairs[0]!.line.at(-1)!];
    const across: Point2D = [q[0] - p[0], q[1] - p[1]];
    const towards = COMPASS[hint.up];
    const sign = -across[1] * towards[0] + across[0] * towards[1] > 0 ? 1 : -1;
    const axis = frame(p, [p[0] - sign * across[1], p[1] + sign * across[0]]);
    const steps = stairs.map((stair) => {
      const [s, t] = [axis.of(stair.line[0]!), axis.of(stair.line.at(-1)!)];
      return {
        id: stair.id,
        along: (s.along + t.along) / 2,
        across: (s.across + t.across) / 2,
        length: Math.hypot(t.along - s.along, t.across - s.across),
        skew: Math.abs(t.along - s.along),
      };
    });
    const lanes: (typeof steps)[] = [];
    for (const step of steps) {
      const lane = lanes.find((l) => Math.abs(l[0]!.across - step.across) < SAME_LANE);
      if (lane) lane.push(step);
      else lanes.push([step]);
    }
    // Which side is the first one's? Left of the way up is positive.
    const side = hint.first ? COMPASS[hint.first] : null;
    const left = side ? Math.sign(side[1] * axis.u[0] - side[0] * axis.u[1]) : 0;
    lanes.sort((a, b) => left * (b[0]!.across - a[0]!.across));
    if (
      steps.some((step) => step.skew > 0.2 * step.length) ||
      lanes.length > 2 ||
      (lanes.length === 2 && left === 0)
    ) {
      result.warnings.push(`${id}: neither one flight nor two side by side as told; not drawn`);
      continue;
    }

    const bottom = lower.baseAltitude - level.baseAltitude;
    const top = upper.baseAltitude - level.baseAltitude;
    let climbed = 0;
    const flights = lanes.map((lane, i) => {
      // The second one comes back.
      const direction = i === 0 ? 1 : -1;
      lane.sort((a, b) => direction * (a.along - b.along));
      const width = Math.max(...lane.map((step) => step.length));
      const [first, last] = [lane[0]!, lane.at(-1)!];
      const from = climbed;
      climbed += lane.length;
      const flight: VenueFlight = {
        id: `${id}:flight:${i}`,
        levelId: level.id,
        kind: 'stairs',
        from: axis.at(first.along, first.across),
        to: axis.at(last.along, first.across),
        width: round(width),
        bottom: round(bottom + ((top - bottom) * from) / steps.length),
        top: round(bottom + ((top - bottom) * climbed) / steps.length),
        steps: lane.map((step) => round(Math.abs(step.along - first.along))),
      };
      for (const step of lane) result.flightOfStair.set(step.id, flight.id);
      return { flight, width, first, last };
    });
    const [one, two] = flights;
    if (one && two) {
      // As deep as the flights are wide, from where each of them ends and begins.
      const far = Math.max(one.last.along, two.first.along) + Math.max(one.width, two.width);
      const outward = Math.sign(two.first.across - one.first.across);
      const outer = [
        one.first.across - (outward * one.width) / 2,
        two.first.across + (outward * two.width) / 2,
      ] as const;
      const middle = (one.first.across + two.first.across) / 2;
      one.flight.landing = [
        [
          axis.at(one.last.along, outer[0]),
          axis.at(far, outer[0]),
          axis.at(far, outer[1]),
          axis.at(two.first.along, outer[1]),
          // One corner less where the flights end side by side.
          ...(Math.abs(two.first.along - one.last.along) < 0.05
            ? []
            : [axis.at(two.first.along, middle), axis.at(one.last.along, middle)]),
        ],
      ];
    }
    result.flights.push(...flights.map(({ flight }) => flight));

    // Everything on that level within the staircase is a handrail of it.
    const reach = Math.max(...steps.map((step) => step.length)) + 0.6;
    const [near, end] = [
      Math.min(...steps.map((step) => step.along)) - reach,
      Math.max(...steps.map((step) => step.along)) + reach,
    ];
    const [right, leftmost] = [
      Math.min(...steps.map((step) => step.across - step.length / 2)) - 0.6,
      Math.max(...steps.map((step) => step.across + step.length / 2)) + 0.6,
    ];
    const inside = (points: readonly Point2D[]) =>
      points.every((point) => {
        const at = axis.of(point);
        return at.along >= near && at.along <= end && at.across >= right && at.across <= leftmost;
      });
    for (const { id: rail, levelId, polygon } of input.obstacles) {
      if (levelId === level.id && inside(polygon[0]!)) result.replaced.add(rail);
    }
    for (const { id: rail, levelId, line } of input.lineObstacles ?? []) {
      if (levelId === level.id && inside(line)) result.replaced.add(rail);
    }
  }
}
