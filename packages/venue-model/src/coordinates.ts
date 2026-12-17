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

/**
 * WGS84 to metres east and north of an origin (local tangent plane). Over a venue of a
 * kilometre the error is a few centimetres, far below the accuracy of the outlines.
 */
export function localProjection(origin: { lat: number; lon: number }) {
  const phi = (origin.lat * Math.PI) / 180;
  // Metres per degree on the WGS84 ellipsoid at this latitude.
  const perLat = 111_132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const perLon = 111_412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  return {
    toLocal: (lat: number, lon: number): Point2D => [
      roundCentimetres((lon - origin.lon) * perLon),
      roundCentimetres((lat - origin.lat) * perLat),
    ],
    toWgs84: ([x, y]: Point2D) => ({ lat: origin.lat + y / perLat, lon: origin.lon + x / perLon }),
  };
}

/** Centimetres are plenty and keep the JSON small. */
const roundCentimetres = (value: number) => Math.round(value * 100) / 100;

const normalize = (degrees: number) => ((degrees % 360) + 360) % 360;

/**
 * A compass heading (degrees clockwise from magnetic north, as phones report it) as a map
 * heading (degrees clockwise from the model's +y axis), using the model's `compass`.
 */
export function compassToMapHeading(
  compass: { mapBearing: number; declination: number } | undefined,
  heading: number,
): number {
  return normalize(heading + (compass?.declination ?? 0) - (compass?.mapBearing ?? 0));
}

/** A map heading (degrees clockwise from the model's +y axis) as a true bearing. */
export function mapToTrueHeading(
  compass: { mapBearing: number } | undefined,
  heading: number,
): number {
  return normalize(heading + (compass?.mapBearing ?? 0));
}
