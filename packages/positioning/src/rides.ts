/*
 * Escalator rides from the accelerometer. No browser gives access to the barometer, and the
 * altitude of the location service does not follow a floor change indoors, but getting on and
 * off an escalator changes the vertical speed, and that can be measured:
 *
 * - The vertical acceleration is integrated to a vertical speed. Its zero drifts within
 *   seconds, so only the change around a moment is used: the mean over 3 s after it minus the
 *   mean over 3 s before it.
 * - The moments are those where the user stops walking (gets on and stands) and starts again
 *   (gets off). A ride is a change one way at the first and the opposite way at the second.
 *
 * Measured on 2026-12-26 on four rides in the halls of 40C3 (one phone, held in the hand,
 * standing): 0.12 to 0.27 m/s at both ends of every ride; 0.07 m/s or less whenever the user
 * stopped or started walking on a floor. A fifth ride on 2026-12-27 was found as well. Not
 * detected: walking on an escalator, stairs. Elevators have their own detector (`lifts.ts`).
 */

export type Vector3 = readonly [x: number, y: number, z: number];

export interface Ride {
  kind: 'escalator';
  direction: 'up' | 'down';
  /** When the user got on and off (ms, the clock of the samples), to about a second. */
  startedAt: number;
  endedAt: number;
}

export const RIDE = {
  /** Smallest change of the vertical speed that counts as getting on or off (m/s). */
  minSpeedChange: 0.09,
  /** The speed is averaged from this far from the moment… (ms) */
  innerMs: 1_000,
  /** …to this far from it (ms). */
  outerMs: 4_000,
  /** The moment is this long after the last step before standing, or before the first after (ms). */
  stepMs: 500,
  /** Without a step for this long the user stands (ms). */
  standMs: 5_000,
  minMs: 10_000,
  maxMs: 120_000,
  /** Steps on the way (a jolt, a step aside) that do not end a ride. */
  maxSteps: 6,
  /** Time constant of the accelerometer's zero error (ms). */
  biasTauMs: 60_000,
  /** The zero error has to be known this long before anything is detected (ms). */
  warmUpMs: 10_000,
  /** A longer gap between samples starts over: the page was in the background (ms). */
  maxGapMs: 1_000,
} as const;

/**
 * Upward acceleration (m/s²) from one `devicemotion` event. iOS reports both vectors with the
 * opposite sign of the specification; the product of the two is right either way.
 */
export function upwardAcceleration(
  acceleration: Vector3,
  accelerationIncludingGravity: Vector3,
): number | null {
  const gravity = accelerationIncludingGravity.map((value, i) => value - acceleration[i]!);
  const size = Math.hypot(...gravity);
  if (!(size > 1)) return null;
  return acceleration.reduce((sum, value, i) => sum + value * gravity[i]!, 0) / size;
}

export class RideDetector {
  /** Recent vertical speed: `[time, speed]`, enough to look back over one moment. */
  #speeds: [number, number][] = [];
  #speed = 0;
  #bias = 0;
  #since: number | null = null;
  #last: number | null = null;
  #lastStep: number | null = null;
  #standing = false;
  /** Moments to look at once the samples after them are in. */
  #due: { at: number; kind: 'stop' | 'go' }[] = [];
  #boarded: { at: number; change: number; steps: number } | null = null;

  /** Feeds one sample (`upwardAcceleration`); returns a ride once the user has got off. */
  update(timestamp: number, up: number): Ride | null {
    if (!Number.isFinite(up)) return null;
    if (this.#last === null || timestamp - this.#last > RIDE.maxGapMs) {
      this.reset();
      this.#since = this.#last = this.#lastStep = timestamp;
      this.#bias = up;
      return null;
    }
    const ms = Math.max(0, timestamp - this.#last);
    this.#last = timestamp;
    // A plain mean at first, then a slow one.
    const known = Math.min(timestamp - this.#since!, RIDE.biasTauMs);
    this.#bias += (up - this.#bias) * (ms / (known + ms || 1));
    this.#speed += (up - this.#bias) * (ms / 1000);
    this.#speeds.push([timestamp, this.#speed]);
    const keepFrom = timestamp - RIDE.standMs - 2 * RIDE.outerMs;
    if (this.#speeds[0]![0] < keepFrom - 1_000) {
      this.#speeds = this.#speeds.filter(([time]) => time >= keepFrom);
    }

    if (!this.#standing && timestamp - this.#lastStep! > RIDE.standMs) {
      this.#standing = true;
      this.#due.push({ at: this.#lastStep! + RIDE.stepMs, kind: 'stop' });
    }
    if (this.#boarded && timestamp - this.#boarded.at > RIDE.maxMs + RIDE.outerMs) {
      this.#boarded = null;
    }
    const due = this.#due[0];
    if (!due || timestamp < due.at + RIDE.outerMs) return null;
    this.#due.shift();
    return this.#judge(due.at, due.kind);
  }

  /** Tells the detector about a step (`StepDetector`). */
  step(timestamp: number) {
    if (this.#lastStep === null) return;
    if (this.#boarded) this.#boarded.steps += 1;
    if (this.#standing) {
      this.#standing = false;
      this.#due.push({ at: timestamp - RIDE.stepMs, kind: 'go' });
    }
    this.#lastStep = Math.max(this.#lastStep, timestamp);
  }

  #judge(at: number, kind: 'stop' | 'go'): Ride | null {
    if (at - RIDE.outerMs < this.#since! + RIDE.warmUpMs) return null;
    const mean = (from: number, to: number) => {
      let sum = 0;
      let count = 0;
      for (const [time, speed] of this.#speeds) {
        if (time < from || time > to) continue;
        sum += speed;
        count += 1;
      }
      return count ? sum / count : null;
    };
    const before = mean(at - RIDE.outerMs, at - RIDE.innerMs);
    const after = mean(at + RIDE.innerMs, at + RIDE.outerMs);
    if (before === null || after === null) return null;
    const change = after - before;
    const boarded = this.#boarded;
    if (kind === 'go' && boarded) {
      const long = at - boarded.at;
      const opposite = Math.sign(change) === -Math.sign(boarded.change);
      if (Math.abs(change) >= RIDE.minSpeedChange && opposite && long >= RIDE.minMs) {
        this.#boarded = null;
        if (long > RIDE.maxMs) return null;
        return {
          kind: 'escalator',
          direction: boarded.change > 0 ? 'up' : 'down',
          startedAt: boarded.at,
          endedAt: at,
        };
      }
      // Walked on without getting off: it was no ride, or not one this can follow.
      if (boarded.steps > RIDE.maxSteps) this.#boarded = null;
    }
    if (kind === 'stop') {
      if (Math.abs(change) >= RIDE.minSpeedChange) this.#boarded = { at, change, steps: 0 };
      else if (boarded && boarded.steps > RIDE.maxSteps) this.#boarded = null;
    }
    return null;
  }

  reset() {
    this.#speeds = [];
    this.#speed = 0;
    this.#bias = 0;
    this.#since = null;
    this.#last = null;
    this.#lastStep = null;
    this.#standing = false;
    this.#due = [];
    this.#boarded = null;
  }
}
