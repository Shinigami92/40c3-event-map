import type { Point2D } from '@event-map/venue-model';
import { MANUAL_ACCURACY } from './position.ts';

/**
 * Limits for taking the own position from the device's location service. Indoors it is
 * often off by tens of metres (SPEC.md §7), so a reading is only used when it claims to be
 * as precise as a position set by hand can be, and when it lies at the venue.
 */
export const LOCATION_FIX = {
  /** Readings less precise than this (radius, metres) are refused. */
  maxAccuracy: MANUAL_ACCURACY.max,
  /** Readings farther than this from every floor of the venue (metres) are refused. */
  maxDistanceFromVenue: 250,
} as const;

export type LocationFix =
  | { ok: true; point: Point2D; accuracyMeters: number }
  /** `imprecise`: the reading's radius is too large; `away`: it is not at the venue. */
  | { ok: false; reason: 'imprecise' | 'away'; accuracyMeters: number; distanceMeters: number };

/**
 * Decides whether a device location reading (already in venue coordinates) may become the
 * own position. `distanceToVenue` is the distance to the nearest floor, 0 when on one.
 */
export function locationFix(
  point: Point2D,
  accuracyMeters: number,
  distanceToVenue: number,
): LocationFix {
  if (!(distanceToVenue <= LOCATION_FIX.maxDistanceFromVenue)) {
    return { ok: false, reason: 'away', accuracyMeters, distanceMeters: distanceToVenue };
  }
  if (!(accuracyMeters <= LOCATION_FIX.maxAccuracy)) {
    return { ok: false, reason: 'imprecise', accuracyMeters, distanceMeters: distanceToVenue };
  }
  return { ok: true, point: [point[0], point[1]], accuracyMeters };
}
