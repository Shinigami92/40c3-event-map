/*
 * Elevator rides from the accelerometer, next to the escalator rides of `rides.ts`. An elevator
 * is much easier to tell: whoever stands still in one is pushed one way for seconds, and later
 * the other way until the speed is gone. Integrating between two quiet moments gives the speed
 * and, unlike on an escalator, a usable height: nothing else moves a standing person metres up
 * or down.
 *
 * Measured on 2026-12-27 on one ride over one floor in the Central Entrance of 40C3 (one phone,
 * held in the hand): 1.2 m/s at most, 3.9 m in 6 s. Nothing else in 32 minutes of recordings,
 * with five escalator rides and much standing around, was taken for one.
 */

export interface LiftRide {
  kind: 'elevator';
  direction: 'up' | 'down';
  /** How far it went (metres, always positive), to about a metre. */
  height: number;
  /** When the car started and stopped (ms, the clock of the samples). */
  startedAt: number;
  endedAt: number;
}

export const LIFT = {
  /** The acceleration is looked at in means over this long (ms). */
  binMs: 500,
  /** Standing still for this long tells the accelerometer's zero (ms). */
  quietMs: 3_000,
  /** Means this close to the zero are quiet (m/s²). */
  quiet: 0.15,
  /** A mean this far from the zero may be the car starting (m/s²). */
  push: 0.2,
  /** The car has stopped when it was quiet for this long at the end (ms)… */
  stopMs: 1_500,
  /** …and the speed is back to this share of the highest one. */
  stopShare: 0.3,
  /** Slower than this is an escalator, a lowered hand or drift (m/s). */
  minSpeed: 0.5,
  /** Less than this is no floor (metres). */
  minHeight: 2,
  /** Without this speed after `startMs` it was not a car starting (m/s, ms). */
  startSpeed: 0.25,
  startMs: 2_000,
  /** Beyond this the integrated speed is worthless (ms). */
  maxMs: 60_000,
  /** A longer gap between samples starts over: the page was in the background (ms). */
  maxGapMs: 1_000,
} as const;

interface Moving {
  startedAt: number;
  zero: number;
  speed: number;
  height: number;
  /** Highest speed so far, with its sign. */
  peak: number;
  quietFor: number;
}

export class LiftDetector {
  #bin: { from: number; sum: number; count: number } | null = null;
  /** Means of the last quiet stretch. */
  #still: number[] = [];
  #moving: Moving | null = null;
  #last: number | null = null;

  /** Feeds one sample (`upwardAcceleration`); returns a ride once the car has stopped. */
  update(timestamp: number, up: number): LiftRide | null {
    if (!Number.isFinite(up)) return null;
    if (this.#last !== null && timestamp - this.#last > LIFT.maxGapMs) this.reset();
    this.#last = timestamp;
    this.#bin ??= { from: timestamp, sum: 0, count: 0 };
    const bin = this.#bin;
    const ms = timestamp - bin.from;
    if (ms < LIFT.binMs || bin.count === 0) {
      bin.sum += up;
      bin.count += 1;
      return null;
    }
    this.#bin = { from: timestamp, sum: up, count: 1 };
    return this.#judge(bin.from, timestamp, bin.sum / bin.count);
  }

  /** Tells the detector about a step (`StepDetector`): who walks does not ride. */
  step() {
    this.#still = [];
    this.#moving = null;
  }

  #judge(from: number, to: number, mean: number): LiftRide | null {
    const seconds = (to - from) / 1000;
    if (!this.#moving) {
      const known = this.#still.length * LIFT.binMs >= LIFT.quietMs;
      const zero = median(this.#still);
      if (zero !== null && Math.abs(mean - zero) > (known ? LIFT.push : LIFT.quiet)) {
        // Before the zero is known, anything that is not quiet starts the wait over.
        if (!known) this.#still = [];
        else {
          this.#moving = { startedAt: from, zero, speed: 0, height: 0, peak: 0, quietFor: 0 };
        }
      }
      if (!this.#moving) {
        this.#still = [...this.#still, mean].slice(-(2 * LIFT.quietMs) / LIFT.binMs);
        return null;
      }
    }

    const ride = this.#moving;
    const before = ride.speed;
    ride.speed += (mean - ride.zero) * seconds;
    ride.height += ((before + ride.speed) / 2) * seconds;
    if (Math.abs(ride.speed) > Math.abs(ride.peak)) ride.peak = ride.speed;
    ride.quietFor = Math.abs(mean - ride.zero) <= LIFT.quiet ? ride.quietFor + seconds * 1000 : 0;

    const ms = to - ride.startedAt;
    const top = Math.abs(ride.peak);
    const stopped = ride.quietFor >= LIFT.stopMs && Math.abs(ride.speed) <= LIFT.stopShare * top;
    if (!stopped) {
      if (ms > LIFT.maxMs || (ms >= LIFT.startMs && top < LIFT.startSpeed)) this.step();
      return null;
    }
    this.step();
    const endedAt = to - ride.quietFor;
    // What is left of the speed is drift, which grew over the ride.
    const height = ride.height - (ride.speed * (ms - ride.quietFor)) / 2000;
    if (top < LIFT.minSpeed || Math.abs(height) < LIFT.minHeight) return null;
    if (Math.sign(height) !== Math.sign(ride.peak)) return null;
    return {
      kind: 'elevator',
      direction: height > 0 ? 'up' : 'down',
      height: Math.abs(height),
      startedAt: ride.startedAt,
      endedAt,
    };
  }

  reset() {
    this.#bin = null;
    this.#last = null;
    this.step();
  }
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
}
