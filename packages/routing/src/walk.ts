import type { Point2D } from '@event-map/venue-model';
import { cellOf, type NavGrid } from './nav-grid.ts';
import { lineOfSight } from './route.ts';

/*
 * Map matching for dead reckoning: a step must not lead through walls, obstacles or off the
 * floor. Like walking along a wall, a step against it keeps the part along the wall.
 */

/** Where a step from `from` towards `to` on a floor ends, given what is walkable. */
export function constrainStep(nav: NavGrid, levelId: string, from: Point2D, to: Point2D): Point2D {
  const grid = nav.levels.find((level) => level.levelId === levelId);
  if (!grid) return to; // no navigation data for this level: nothing to check against
  const start = cellOf(grid, nav.cellSize, from);
  // Placed on something unwalkable (a stand, a column): let the user walk off it.
  if (start === null || !grid.walkable[start]) return to;
  if (lineOfSight(grid, nav.cellSize, from, to)) return to;
  const slides: Point2D[] = [
    [to[0], from[1]],
    [from[0], to[1]],
  ];
  let best: Point2D = from;
  let bestDistance = 0;
  for (const slide of slides) {
    const distance = Math.hypot(slide[0] - from[0], slide[1] - from[1]);
    if (distance > bestDistance && lineOfSight(grid, nav.cellSize, from, slide)) {
      best = slide;
      bestDistance = distance;
    }
  }
  return best;
}
