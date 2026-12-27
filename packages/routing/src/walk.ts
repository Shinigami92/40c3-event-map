import type { Point2D } from '@event-map/venue-model';
import { cellOf, type NavGrid } from './nav-grid.ts';
import { lineOfSight } from './route.ts';

/*
 * Map matching for dead reckoning: a step must not lead through walls, obstacles or off the
 * floor. Like walking along a wall, a step against it keeps the part along the wall.
 *
 * Tables and other low obstacles do not count (`LevelGrid.passable`): in the assembly halls
 * they are everywhere, and a position a metre off got stuck behind the first one while the
 * user walked on. Steps alone were 8 m off after a walk of 40 m through Hall A1, with the
 * tables in the way 35 m.
 */

/** Where a step from `from` towards `to` on a floor ends, given what is walkable. */
export function constrainStep(nav: NavGrid, levelId: string, from: Point2D, to: Point2D): Point2D {
  const grid = nav.levels.find((level) => level.levelId === levelId);
  if (!grid) return to; // no navigation data for this level: nothing to check against
  const start = cellOf(grid, nav.cellSize, from);
  // Placed on something unwalkable (a stand, a column): let the user walk off it.
  if (start === null || !grid.passable[start]) return to;
  if (lineOfSight(grid, nav.cellSize, from, to, grid.passable)) return to;
  const slides: Point2D[] = [
    [to[0], from[1]],
    [from[0], to[1]],
  ];
  let best: Point2D = from;
  let bestDistance = 0;
  for (const slide of slides) {
    const distance = Math.hypot(slide[0] - from[0], slide[1] - from[1]);
    if (distance > bestDistance && lineOfSight(grid, nav.cellSize, from, slide, grid.passable)) {
      best = slide;
      bestDistance = distance;
    }
  }
  return best;
}

export const PASS = {
  /** A step that keeps less than this share of its length walked head-on into something. */
  minProgress: 0.5,
  /** After walking on against it for this long, the user is past it (metres). */
  after: 2,
  /** Never pass anything thicker than this (metres). */
  atMost: 8,
} as const;

/**
 * Follows counted steps over a floor (`constrainStep`), without getting stuck: a user who
 * keeps walking although the map has something in the way is next to it, not in front of it
 * (positions are metres off, stands move). Once they have walked `PASS.after` head-on against
 * it, the position goes on behind it. Walking along a wall never adds up to that, and a
 * position never leaves the floor.
 */
export class StepWalker {
  #at: Point2D | null = null;
  #levelId: string | null = null;
  /** The way walked against what is in front, not yet made. */
  #pressed: Point2D = [0, 0];

  step(nav: NavGrid, levelId: string, from: Point2D, delta: Point2D): Point2D {
    const moved = !this.#at || this.#at[0] !== from[0] || this.#at[1] !== from[1];
    if (moved || this.#levelId !== levelId) this.reset(); // placed elsewhere in the meantime
    let next = constrainStep(nav, levelId, from, [from[0] + delta[0], from[1] + delta[1]]);
    const kept = Math.hypot(next[0] - from[0], next[1] - from[1]);
    if (kept >= PASS.minProgress * Math.hypot(...delta)) {
      this.#pressed = [0, 0];
    } else {
      this.#pressed = [this.#pressed[0] + delta[0], this.#pressed[1] + delta[1]];
      const length = Math.hypot(...this.#pressed);
      const behind: Point2D = [from[0] + this.#pressed[0], from[1] + this.#pressed[1]];
      if (length >= PASS.after && length <= PASS.atMost && isPassable(nav, levelId, behind)) {
        next = behind;
        this.#pressed = [0, 0];
      }
    }
    this.#at = next;
    this.#levelId = levelId;
    return next;
  }

  reset() {
    this.#at = null;
    this.#levelId = null;
    this.#pressed = [0, 0];
  }
}

function isPassable(nav: NavGrid, levelId: string, point: Point2D): boolean {
  const grid = nav.levels.find((level) => level.levelId === levelId);
  const cell = grid && cellOf(grid, nav.cellSize, point);
  return cell != null && grid!.passable[cell] === 1;
}
