/*
 * Which way the user is looking, from the device orientation sensors. Degrees clockwise from
 * north (0 = north, 90 = east). Stays on the device: it steers the camera and the own marker
 * and is never stored or sent.
 *
 * The direction is where the phone "points": the top edge when the phone lies flat, the back
 * camera when it is held upright, blended in between. That way the heading does not jump when
 * the user lifts the phone.
 */

export const normalizeDegrees = (degrees: number) => ((degrees % 360) + 360) % 360;

/** Signed shortest turn from `from` to `to`, in (-180, 180]. */
export function angleDifference(from: number, to: number): number {
  const d = normalizeDegrees(to - from);
  return d > 180 ? d - 360 : d;
}

/** Interpolates along the shorter way round (`t` from 0 to 1). */
export const lerpAngle = (from: number, to: number, t: number) =>
  normalizeDegrees(from + angleDifference(from, to) * t);

export interface OrientationAngles {
  /** Rotation around the vertical axis (counter-clockwise), degrees. */
  alpha: number;
  /** Front-to-back tilt, degrees (90 = upright). */
  beta: number;
  /** Left-to-right tilt, degrees. */
  gamma: number;
}

const RAD = Math.PI / 180;

/**
 * The heading the device points to in the frame of `alpha` (W3C device orientation: Z-X'-Y''
 * intrinsic rotation, earth frame x east, y north, z up). `screenAngle` is the screen
 * orientation angle (`screen.orientation.angle`), so that "top" is the top of what the user
 * sees. Returns null when the direction is undefined (phone pointing straight up or down).
 */
export function headingFromOrientation(
  { alpha, beta, gamma }: OrientationAngles,
  screenAngle = 0,
): number | null {
  const [cA, sA] = [Math.cos(alpha * RAD), Math.sin(alpha * RAD)];
  const [cB, sB] = [Math.cos(beta * RAD), Math.sin(beta * RAD)];
  const [cG, sG] = [Math.cos(gamma * RAD), Math.sin(gamma * RAD)];
  // Rotation matrix R = Rz(alpha) · Rx(beta) · Ry(gamma); only the two horizontal rows.
  const r00 = cA * cG - sA * sB * sG;
  const r01 = -sA * cB;
  const r02 = cA * sG + sA * sB * cG;
  const r10 = sA * cG + cA * sB * sG;
  const r11 = cA * cB;
  const r12 = sA * sG - cA * sB * cG;
  // Screen top in device coordinates, and the back of the device (0, 0, -1).
  const [ux, uy] = [Math.sin(screenAngle * RAD), Math.cos(screenAngle * RAD)];
  const east = r00 * ux + r01 * uy - r02;
  const north = r10 * ux + r11 * uy - r12;
  if (Math.hypot(east, north) < 1e-3) return null;
  return normalizeDegrees(Math.atan2(east, north) / RAD);
}

export interface OrientationSample extends OrientationAngles {
  /** True when `alpha` is relative to north (Android `deviceorientationabsolute`). */
  absolute: boolean;
  /** iOS: heading of the top edge relative to magnetic north (tilt-compensated). */
  webkitCompassHeading?: number | null;
  /** iOS: accuracy in degrees; negative when the compass is not calibrated. */
  webkitCompassAccuracy?: number | null;
}

/**
 * How the iOS heading combines the gyroscope with the compass. Tuned on a walk along the CCH
 * (field recorder, SPEC.md, follow view "Heading"): the compass swung 30-60° next to the facade while the
 * gyroscope kept the walking direction within a few degrees for minutes.
 */
export const HEADING_FUSION = {
  /** After the first compass reading, align quickly for this long (ms)… */
  settleMs: 5_000,
  /** …with this time constant (ms). */
  quickTauMs: 1_000,
  /** Then the compass corrects the gyroscope's drift slowly, with this time constant (ms). */
  tauMs: 30_000,
  /** Compass readings this far from the current heading are disturbances and ignored (°)… */
  gateDegrees: 25,
  /** …unless they disagree for this long: then the heading slowly follows them again (ms). */
  realignAfterMs: 30_000,
  /** Longest gap between readings that counts as elapsed time (ms). */
  maxStepMs: 1_000,
  /**
   * After a longer gap the page was in the background, where iOS may move the zero of `alpha`
   * (by 80° in a field test): align with the compass again if it disagrees (ms).
   */
  pausedMs: 2_000,
} as const;

/**
 * Turns orientation events into a heading relative to north.
 *
 * - Absolute events (Android): directly.
 * - iOS: `alpha` comes from the gyroscope and has an arbitrary zero; `webkitCompassHeading`
 *   follows only the top edge and is disturbed by steel and walls. While the phone is roughly
 *   flat both describe the same direction, which gives the offset of the `alpha` frame. Turns
 *   come from `alpha`; the compass only corrects the offset, slowly, and not when it jumps
 *   (`HEADING_FUSION`). The offset is used for any tilt.
 */
export class HeadingEstimator {
  #offset: number | null = null;
  #since = 0;
  #last = 0;
  #lastEvent: number | null = null;
  #paused = false;
  #disagreeSince: number | null = null;

  /** `timestamp`: the event's time in milliseconds (`event.timeStamp`). */
  update(sample: OrientationSample, screenAngle = 0, timestamp?: number): number | null {
    const relative = headingFromOrientation(sample, screenAngle);
    if (sample.absolute) return relative;
    const compass = sample.webkitCompassHeading;
    if (compass == null || !Number.isFinite(compass)) return null;
    if (timestamp !== undefined) {
      if (this.#lastEvent !== null && timestamp - this.#lastEvent > HEADING_FUSION.pausedMs) {
        this.#paused = true;
      }
      this.#lastEvent = timestamp;
    }
    const calibrated = (sample.webkitCompassAccuracy ?? 0) >= 0;
    const flat = Math.abs(sample.beta) < 30 && Math.abs(sample.gamma) < 30;
    if (calibrated && flat) {
      const topEdge = headingFromOrientation(sample, 0);
      if (topEdge !== null) this.#correct(normalizeDegrees(compass - topEdge), timestamp);
    }
    if (this.#offset === null || relative === null) {
      return normalizeDegrees(compass + screenAngle);
    }
    return normalizeDegrees(relative + this.#offset);
  }

  #correct(measured: number, timestamp: number | undefined) {
    const f = HEADING_FUSION;
    const now = timestamp ?? this.#last + 1000 / 60;
    if (this.#offset === null) {
      this.#offset = measured;
      this.#since = this.#last = now;
      return;
    }
    if (this.#paused) {
      this.#paused = false;
      if (Math.abs(angleDifference(this.#offset, measured)) > f.gateDegrees) {
        this.#offset = measured;
        this.#since = this.#last = now;
        this.#disagreeSince = null;
        return;
      }
    }
    const dt = Math.min(Math.max(now - this.#last, 0), f.maxStepMs);
    this.#last = now;
    const error = angleDifference(this.#offset, measured);
    const settled = now - this.#since > f.settleMs;
    if (settled && Math.abs(error) > f.gateDegrees) {
      this.#disagreeSince ??= now;
      if (now - this.#disagreeSince < f.realignAfterMs) return;
    } else {
      this.#disagreeSince = null;
    }
    const tau = settled ? f.tauMs : f.quickTauMs;
    this.#offset = normalizeDegrees(this.#offset + error * (1 - Math.exp(-dt / tau)));
  }

  reset() {
    this.#offset = null;
    this.#lastEvent = null;
    this.#paused = false;
    this.#disagreeSince = null;
  }
}

/** How long a direction set by hand holds against the compass. */
export const HEADING_CORRECTION = {
  /** It is trusted for this long after the last change (ms)… */
  holdMs: 120_000,
  /** …then it fades out with this time constant (ms), as the compass is right again elsewhere. */
  fadeMs: 30_000,
  /** What is left below this is nothing (°). */
  minDegrees: 0.5,
} as const;

/**
 * Degrees the user turned the view by hand, against a compass that is off. What disturbs a
 * compass is a matter of the place, so the correction is one too. Kept for good, an old one is the
 * likely reason why the own marker went 35° the wrong way in a field test, 44 m off after 82 m
 * (2026-12-27).
 */
export class HeadingCorrection {
  #degrees = 0;
  #changedAt = 0;

  /** Turns by `degrees` more. */
  turn(degrees: number, now: number) {
    this.#degrees = angleDifference(0, this.at(now) + degrees);
    this.#changedAt = now;
  }

  /** The degrees to add to the compass at a time. */
  at(now: number): number {
    const fading = now - this.#changedAt - HEADING_CORRECTION.holdMs;
    if (fading <= 0) return this.#degrees;
    const left = this.#degrees * Math.exp(-fading / HEADING_CORRECTION.fadeMs);
    return Math.abs(left) < HEADING_CORRECTION.minDegrees ? 0 : left;
  }

  reset() {
    this.#degrees = 0;
  }
}
