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
 * Turns orientation events into a heading relative to north.
 *
 * - Absolute events (Android): directly.
 * - iOS: `alpha` has an arbitrary zero, and `webkitCompassHeading` follows only the top edge.
 *   While the phone is roughly flat both describe the same direction, which gives the offset
 *   of the `alpha` frame; the offset is then used for any tilt.
 */
export class HeadingEstimator {
  #offset: number | null = null;

  update(sample: OrientationSample, screenAngle = 0): number | null {
    const relative = headingFromOrientation(sample, screenAngle);
    if (sample.absolute) return relative;
    const compass = sample.webkitCompassHeading;
    if (compass == null || !Number.isFinite(compass)) return null;
    const calibrated = (sample.webkitCompassAccuracy ?? 0) >= 0;
    const flat = Math.abs(sample.beta) < 30 && Math.abs(sample.gamma) < 30;
    if (calibrated && flat) {
      const topEdge = headingFromOrientation(sample, 0);
      if (topEdge !== null) {
        const offset = normalizeDegrees(compass - topEdge);
        this.#offset = this.#offset === null ? offset : lerpAngle(this.#offset, offset, 0.1);
      }
    }
    if (this.#offset === null || relative === null) {
      return normalizeDegrees(compass + screenAngle);
    }
    return normalizeDegrees(relative + this.#offset);
  }

  reset() {
    this.#offset = null;
  }
}
