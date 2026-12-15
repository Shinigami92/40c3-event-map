import concaveman from 'concaveman';
import type { Point2D, Polygon } from '@event-map/venue-model';

export interface SyntheticFloorOptions {
  /** Grid cell size for clustering, in metres. Features closer than about one cell are merged. */
  cellSize: number;
  /** Edges are sampled at least every `sampleSpacing` metres. */
  sampleSpacing: number;
  /** concaveman concavity: lower values follow the points more closely. */
  concavity: number;
  /** Discard clusters whose hull is smaller than this, in square metres. */
  minArea: number;
}

export const defaultSyntheticFloorOptions: SyntheticFloorOptions = {
  cellSize: 6,
  sampleSpacing: 2,
  concavity: 2,
  minArea: 20,
};

/** Samples points along a polyline so that long edges also contribute to the hull. */
export function samplePolyline(points: readonly Point2D[], spacing: number): Point2D[] {
  const result: Point2D[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    result.push(a);
    const b = points[i + 1];
    if (!b) break;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.floor(length / spacing);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      result.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return result;
}

/** Shoelace area of a ring. */
export function ringArea(ring: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

/** Groups points into clusters of 8-connected occupied grid cells. */
export function clusterPoints(points: readonly Point2D[], cellSize: number): Point2D[][] {
  const cells = new Map<string, Point2D[]>();
  const keyOf = (cx: number, cy: number) => `${cx},${cy}`;
  for (const point of points) {
    const key = keyOf(Math.floor(point[0] / cellSize), Math.floor(point[1] / cellSize));
    let bucket = cells.get(key);
    if (!bucket) cells.set(key, (bucket = []));
    bucket.push(point);
  }

  const visited = new Set<string>();
  const clusters: Point2D[][] = [];
  for (const start of cells.keys()) {
    if (visited.has(start)) continue;
    visited.add(start);
    const cluster: Point2D[] = [];
    const queue = [start];
    while (queue.length > 0) {
      const key = queue.pop()!;
      cluster.push(...cells.get(key)!);
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const neighbour = keyOf(cx + dx, cy + dy);
          if (!visited.has(neighbour) && cells.has(neighbour)) {
            visited.add(neighbour);
            queue.push(neighbour);
          }
        }
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}

/**
 * Approximates floor outlines from the features known on a level.
 *
 * Used when the source does not expose space/building geometry (c3nav restricts it).
 * The result is clearly an approximation and must be flagged `synthetic`.
 */
export function synthesizeFloors(
  featurePaths: readonly (readonly Point2D[])[],
  options: SyntheticFloorOptions = defaultSyntheticFloorOptions,
): Polygon[] {
  const points = featurePaths.flatMap((path) => samplePolyline(path, options.sampleSpacing));
  const floors: Polygon[] = [];
  for (const cluster of clusterPoints(points, options.cellSize)) {
    if (cluster.length < 3) continue;
    const hull = concaveman(cluster as number[][], options.concavity, 0) as Point2D[];
    // concaveman returns a closed ring (first point repeated); our rings are implicitly closed.
    const ring = hull.slice(0, -1);
    if (ring.length >= 3 && ringArea(ring) >= options.minArea) floors.push([ring]);
  }
  return floors;
}
