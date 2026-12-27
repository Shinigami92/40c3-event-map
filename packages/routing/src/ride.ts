import type { Point2D } from '@event-map/venue-model';
import { levelOfNode, type NavGrid } from './nav-grid.ts';

/*
 * Map matching for escalators and elevators: the motion sensors tell that the user rode up or
 * down (`RideDetector` and `LiftDetector` in `packages/positioning`), the map tells which
 * staircase or elevator that was, on which floor it ends and where.
 */

export interface RideMatch {
  toLevelId: string;
  /** Where the staircase or elevator ends on that floor. */
  exit: Point2D;
  /** How far the position was from where it starts (metres). */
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

export interface LiftMatchOptions {
  /** How far the position may be from the elevator (metres). */
  maxDistance?: number;
  /**
   * How far the measured height may be from the one between two floors, as a share of the
   * latter: the measurement drifts, and maps round the heights of their floors.
   */
  tolerance?: number;
}

/**
 * The floor a user on `levelId` at `point` came to by riding `height` metres `direction` in an
 * elevator, or null if none near them goes there. Where several stand side by side it is the
 * nearest one: they stop at the same floors.
 */
export function matchLift(
  nav: NavGrid,
  levelId: string,
  point: Point2D,
  direction: 'up' | 'down',
  height: number,
  options: LiftMatchOptions = {},
): RideMatch | null {
  const { maxDistance = 25, tolerance = 0.4 } = options;
  const grid = nav.levels.find((level) => level.levelId === levelId);
  if (!grid) return null;
  let best: (RideMatch & { off: number }) | null = null;
  for (const portal of nav.portals) {
    if (portal.kind !== 'elevator') continue;
    // The stops are in the order of the map's list, not of their heights.
    const climbs = portal.climbMeters > 0 === (direction === 'up');
    const [from, to] = climbs ? [portal.lower, portal.upper] : [portal.upper, portal.lower];
    if (levelOfNode(nav, from) !== grid) continue;
    const climb = Math.abs(portal.climbMeters);
    const off = Math.abs(height - climb);
    const [x, y] = portal.point;
    const distance = Math.hypot(point[0] - x, point[1] - y);
    if (off > climb * tolerance || distance > maxDistance) continue;
    if (best && (off > best.off || (off === best.off && distance >= best.distance))) continue;
    best = { toLevelId: levelOfNode(nav, to).levelId, exit: [x, y], distance, off };
  }
  if (!best) return null;
  const { toLevelId, exit, distance } = best;
  return { toLevelId, exit, distance };
}
