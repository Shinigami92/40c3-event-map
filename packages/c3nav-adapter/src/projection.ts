import type { Point2D } from '@event-map/venue-model';
import type { RawProjection } from './raw-schemas.ts';

/*
 * From c3nav's map frame to WGS84. c3nav can publish how its frame lies in UTM
 * (`/api/v2/map/projection/`): shifted by `zero_point`, then turned by `rotation_matrix`.
 * 39C3 had none, 40C3 has one.
 */

/** GRS80, which UTM zones in Europe (ETRS89) use; WGS84 differs by less than a millimetre. */
const SEMI_MAJOR = 6_378_137;
const FLATTENING = 1 / 298.257222101;
const UTM_SCALE = 0.9996;
const FALSE_EASTING = 500_000;

/** UTM (northern hemisphere) to degrees: Krüger's series, good to well under a millimetre. */
export function utmToWgs84(zone: number, easting: number, northing: number) {
  const n = FLATTENING / (2 - FLATTENING);
  const radius = (SEMI_MAJOR / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const beta = [
    n / 2 - (2 / 3) * n ** 2 + (37 / 96) * n ** 3,
    n ** 2 / 48 + n ** 3 / 15,
    (17 / 480) * n ** 3,
  ];
  const delta = [
    2 * n - (2 / 3) * n ** 2 - 2 * n ** 3,
    (7 / 3) * n ** 2 - (8 / 5) * n ** 3,
    (56 / 15) * n ** 3,
  ];
  const xi = northing / (UTM_SCALE * radius);
  const eta = (easting - FALSE_EASTING) / (UTM_SCALE * radius);
  let [xi0, eta0] = [xi, eta];
  beta.forEach((b, j) => {
    const k = 2 * (j + 1);
    xi0 -= b * Math.sin(k * xi) * Math.cosh(k * eta);
    eta0 -= b * Math.cos(k * xi) * Math.sinh(k * eta);
  });
  const conformal = Math.asin(Math.sin(xi0) / Math.cosh(eta0));
  let phi = conformal;
  delta.forEach((d, j) => (phi += d * Math.sin(2 * (j + 1) * conformal)));
  const lambda = Math.atan2(Math.sinh(eta0), Math.cos(xi0));
  const degrees = 180 / Math.PI;
  return { lat: phi * degrees, lon: zone * 6 - 183 + lambda * degrees };
}

/**
 * The function that places a point of c3nav's map on the globe. Throws when the instance
 * publishes no projection, or one of a kind not seen yet: guessing would misplace everything.
 */
export function c3navToWgs84(projection: RawProjection) {
  const { proj4, zero_point: zero, rotation_matrix: matrix } = projection;
  const zone = /^\+proj=utm \+zone=(\d+) \+ellps=GRS80 \+units=m\b(?!.*\+south)/.exec(proj4 ?? '');
  if (!zone || !zero || !matrix) {
    throw new Error(`c3nav projection missing or not understood: ${JSON.stringify(projection)}`);
  }
  // Row-major 4×4; only the turn in the plane matters, and its inverse is its transpose.
  const [a, b, c, d] = [matrix[0]!, matrix[1]!, matrix[4]!, matrix[5]!];
  if (Math.abs(a * d - b * c - 1) > 1e-6 || Math.abs(a - d) > 1e-9 || Math.abs(b + c) > 1e-9) {
    throw new Error('c3nav projection: the matrix is not a plain rotation');
  }
  return ([x, y]: Point2D) =>
    utmToWgs84(Number(zone[1]), zero[0] + a * x + c * y, zero[1] + b * x + d * y);
}
