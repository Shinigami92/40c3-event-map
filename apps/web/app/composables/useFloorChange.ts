import { normalizeDegrees, type LiftRide, type Position, type Ride } from '@event-map/positioning';
import { matchLift, matchRide, StepWalker, type NavGrid } from '@event-map/routing';
import type { Point2D } from '@event-map/venue-model';

/*
 * After a ride on an escalator (`RideDetector`) or in an elevator (`LiftDetector`) that fits the
 * map near the own position, asks whether the user is on the other floor now. It asks instead of
 * switching by itself: friends see the floor too, and the detection was measured on a few rides
 * only. Until the answer the steps are followed on both floors, so a late "yes" still puts the
 * marker in the right place. All of it stays in memory on this device.
 */

export interface FloorChange {
  kind: 'escalator' | 'elevator';
  direction: 'up' | 'down';
  toLevelId: string;
  /** Where the user would be by now. */
  point: Point2D;
}

/** Longest ride plus the time it takes to notice its end. */
const HEADINGS_KEPT_MS = 130_000;
const HEADING_EVERY_MS = 200;
/** Steps walked between getting off and noticing it. */
const STEPS_KEPT_MS = 12_000;
/** Without an answer the question goes away. */
const ASK_FOR_MS = 120_000;
/** How well the end of an escalator or elevator is known as a position (metres). */
export const FLOOR_CHANGE_ACCURACY = 8;

export function useFloorChange(options: {
  /** The own position, on a floor level. */
  position: () => Pick<Position, 'levelId' | 'point'> | null;
  /** Where the user looks, in map degrees. */
  heading: () => number | null;
  grid: () => NavGrid | null;
}) {
  const pending = shallowRef<FloorChange | null>(null);
  const walker = new StepWalker();
  let headings: [at: number, degrees: number][] = [];
  let steps: { at: number; delta: Point2D }[] = [];
  let placedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(options.heading, (heading) => {
    const now = performance.now();
    if (heading === null || now - (headings.at(-1)?.[0] ?? -Infinity) < HEADING_EVERY_MS) return;
    headings.push([now, heading]);
    if (headings[0]![0] < now - HEADINGS_KEPT_MS - 10_000) {
      headings = headings.filter(([at]) => at >= now - HEADINGS_KEPT_MS);
    }
  });

  /** The mean direction between two moments (clock of `performance.now()`). */
  function facing(from: number, to: number): number | null {
    let [east, north] = [0, 0];
    for (const [at, degrees] of headings) {
      if (at < from || at > to) continue;
      east += Math.sin((degrees * Math.PI) / 180);
      north += Math.cos((degrees * Math.PI) / 180);
    }
    if (Math.hypot(east, north) < 1e-6) return options.heading();
    return normalizeDegrees((Math.atan2(east, north) * 180) / Math.PI);
  }

  function follow(change: FloorChange, delta: Point2D): FloorChange {
    const grid = options.grid();
    if (!grid) return change;
    return { ...change, point: walker.step(grid, change.toLevelId, change.point, delta) };
  }

  /** A counted step; `at` on the clock of the sensor events. */
  function onStep(at: number, delta: Point2D) {
    if (pending.value) pending.value = follow(pending.value, delta);
    steps = [...steps.filter((step) => step.at > at - STEPS_KEPT_MS), { at, delta }];
  }

  function onRide(ride: Ride | LiftRide) {
    const grid = options.grid();
    // The position was set by hand on the way: the user has said which floor it is.
    if (!grid || placedAt > ride.startedAt) return;
    const last = pending.value;
    const from = last ? { levelId: last.toLevelId, point: last.point } : options.position();
    if (!from) return;
    let match;
    if (ride.kind === 'elevator') {
      match = matchLift(grid, from.levelId, from.point, ride.direction, ride.height);
    } else {
      const heading = facing(ride.startedAt, ride.endedAt);
      if (heading === null) return;
      match = matchRide(grid, from.levelId, from.point, ride.direction, heading);
    }
    if (!match) return;
    let change: FloorChange = {
      kind: ride.kind,
      direction: ride.direction,
      toLevelId: match.toLevelId,
      point: match.exit,
    };
    for (const step of steps) if (step.at > ride.endedAt) change = follow(change, step.delta);
    pending.value = change;
    clearTimeout(timer);
    timer = setTimeout(dismiss, ASK_FOR_MS);
  }

  function dismiss() {
    clearTimeout(timer);
    pending.value = null;
  }
  /** The user set their position themselves. */
  function placed() {
    placedAt = performance.now();
    dismiss();
  }

  onBeforeUnmount(() => clearTimeout(timer));
  return { pending: computed(() => pending.value), onStep, onRide, dismiss, placed };
}
