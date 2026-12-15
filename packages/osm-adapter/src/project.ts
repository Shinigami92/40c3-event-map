import type { Point2D } from '@event-map/venue-model';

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
      round((lon - origin.lon) * perLon),
      round((lat - origin.lat) * perLat),
    ],
    toWgs84: ([x, y]: Point2D) => ({ lat: origin.lat + y / perLat, lon: origin.lon + x / perLon }),
  };
}

/** Centimetres are plenty and keep the JSON small. */
const round = (value: number) => Math.round(value * 100) / 100;
