import type { Point2D } from './schema.ts';

/** A position in the renderer's world space (Three.js convention: y up, right-handed). */
export interface WorldPosition {
  x: number;
  y: number;
  z: number;
}

/**
 * Converts venue coordinates (x east, y north, altitude up; metres) to world space.
 *
 * World axes: x = east, y = up, z = south (so that north points along -z, which keeps
 * the right-handed Three.js frame and makes a default camera looking down -z face north).
 *
 * `altitudeOrigin` shifts altitudes so that the scene stays near the origin.
 */
export function venueToWorld(point: Point2D, altitude: number, altitudeOrigin = 0): WorldPosition {
  return { x: point[0], y: altitude - altitudeOrigin, z: -point[1] };
}

/** Inverse of {@link venueToWorld}. */
export function worldToVenue(
  position: WorldPosition,
  altitudeOrigin = 0,
): { point: Point2D; altitude: number } {
  return { point: [position.x, -position.z], altitude: position.y + altitudeOrigin };
}
