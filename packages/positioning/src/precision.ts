import {
  pointInPolygon,
  ringCentroid,
  type Point2D,
  type Polygon,
  type VenueModel,
} from '@event-map/venue-model';
import type { Position } from './position.ts';

/*
 * "Approximate" sharing (SPEC.md §11, "Location precision"): the position is reduced on the
 * sender's device, before encryption. The friend learns the room or area, not the spot.
 *
 * - Inside a room or area of at least MIN_REGION_M2: its centre, with an accuracy that covers
 *   the region and is never the sensor's (docs/CRYPTOGRAPHY.md, "Precision"). The smallest such region wins (a stage rather than the whole hall), but
 *   never one so small that its centre gives the spot away (a table, a booth).
 * - Elsewhere: the centre of a GRID_M square on the same floor.
 *
 * The result depends only on the region or cell, so repeated updates from the same place
 * are identical and jitter does not leak the exact spot.
 */

export const MIN_REGION_M2 = 150;
export const GRID_M = 25;

interface Region {
  polygon: Polygon;
  area: number;
  centre: Point2D;
  /** Radius of a circle of the same area. */
  radius: number;
}

function ringArea(ring: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function polygonArea(polygon: Polygon): number {
  const [outer, ...holes] = polygon;
  return ringArea(outer!) - holes.reduce((sum, hole) => sum + ringArea(hole), 0);
}

export type Approximator = (position: Position) => Position;

/** Prepares the regions of a venue once; the returned function reduces positions. */
export function createApproximator(model: Pick<VenueModel, 'spaces' | 'areas'>): Approximator {
  const byLevel = new Map<string, Region[]>();
  for (const feature of [...model.spaces, ...model.areas]) {
    if (!feature.polygon) continue;
    const area = polygonArea(feature.polygon);
    if (area < MIN_REGION_M2) continue;
    const regions = byLevel.get(feature.levelId) ?? [];
    regions.push({
      polygon: feature.polygon,
      area,
      centre: ringCentroid(feature.polygon[0]!),
      radius: Math.sqrt(area / Math.PI),
    });
    byLevel.set(feature.levelId, regions);
  }
  for (const regions of byLevel.values()) regions.sort((a, b) => a.area - b.area);

  return (position) => {
    const region = byLevel
      .get(position.levelId)
      ?.find((r) => pointInPolygon(position.point, r.polygon));
    const [point, radius]: [Point2D, number] = region
      ? [region.centre, region.radius]
      : [
          [
            (Math.floor(position.point[0] / GRID_M) + 0.5) * GRID_M,
            (Math.floor(position.point[1] / GRID_M) + 0.5) * GRID_M,
          ],
          (GRID_M * Math.SQRT2) / 2,
        ];
    return {
      ...position,
      point,
      // The region's alone: the sensor's estimate changes from one update to the next (step
      // counting widens it with every step), and would show movement inside the region
      // (review of 2026-12-20, C8).
      accuracyMeters: radius,
      approximate: true,
    };
  };
}
