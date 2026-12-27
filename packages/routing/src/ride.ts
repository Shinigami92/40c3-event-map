import type { Point2D } from '@event-map/venue-model';
import type { NavGrid } from './nav-grid.ts';

/*
 * Map matching for escalators: the motion sensors tell that the user rode up or down
 * (`RideDetector` in `packages/positioning`), the map tells which staircase that was, on which
 * floor it ends and where.
 */

export interface RideMatch {
  toLevelId: string;
  /** Where the staircase ends on that floor. */
  exit: Point2D;
  /** How far the position was from where the staircase starts (metres). */
  distance: number;
}

export interface RideMatchOptions {
  /** How far the position may be from the start of the staircase (metres). */
  maxDistance?: number;
  /** How far the user may face away from the direction of the staircase (degrees). */
  maxTurn?: number;
}

/**
 * The staircase a user on `levelId` at `point` took `direction`, or null if none fits. People
 * face where an escalator takes them, so `heading` (map degrees, clockwise from +y) tells its
 * two ends apart, which the map data does not.
 */
export function matchRide(
  nav: NavGrid,
  levelId: string,
  point: Point2D,
  direction: 'up' | 'down',
  heading: number,
  options: RideMatchOptions = {},
): RideMatch | null {
  const { maxDistance = 25, maxTurn = 50 } = options;
  const grid = nav.levels.find((level) => level.levelId === levelId);
  if (!grid) return null;
  const onLevel = (node: number, level = grid) =>
    node >= level.offset && node < level.offset + level.width * level.height;
  const rad = (heading * Math.PI) / 180;
  const facing: Point2D = [Math.sin(rad), Math.cos(rad)];
  let best: RideMatch | null = null;
  for (const portal of nav.portals) {
    if (portal.kind !== 'stairs') continue;
    const [from, to] =
      direction === 'up' ? [portal.lower, portal.upper] : [portal.upper, portal.lower];
    if (!onLevel(from)) continue;
    const target = nav.levels.find((level) => onLevel(to, level));
    if (!target) continue;
    const [a, b] = portal.ends;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) continue;
    const along = ((b[0] - a[0]) * facing[0] + (b[1] - a[1]) * facing[1]) / length;
    if (Math.abs(along) < Math.cos((maxTurn * Math.PI) / 180)) continue;
    const [start, exit] = along > 0 ? [a, b] : [b, a];
    const distance = Math.hypot(point[0] - start[0], point[1] - start[1]);
    if (distance > maxDistance || (best && distance >= best.distance)) continue;
    best = { toLevelId: target.levelId, exit: [exit[0], exit[1]], distance };
  }
  return best;
}
