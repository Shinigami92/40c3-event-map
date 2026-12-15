import { ringCentroid, type Point2D, type VenueModel } from '@event-map/venue-model';
import { cellCenter, nearestWalkable, type LevelGrid, type NavGrid } from '@event-map/routing';
import type { Random } from './random.ts';

/** A place on a floor level (never an intermediate level). */
export interface Target {
  levelId: string;
  point: Point2D;
}

export interface Place extends Target {
  name: string;
}

/** The venue as the simulator sees it: walkable floors and named places to go to. */
export interface SimWorld {
  model: VenueModel;
  nav: NavGrid;
  floors: LevelGrid[];
  places: Place[];
  /** Snaps a target to the nearest walkable spot within `maxDistance` metres. */
  snap(target: Target, maxDistance?: number): Target | null;
  randomPoint(random: Random, levelId?: string): Target;
  randomPlace(random: Random, levelId?: string): Target;
  /** A random walkable spot within `radius` metres of a target. */
  near(random: Random, target: Target, radius: number): Target;
}

export function createWorld(model: VenueModel, nav: NavGrid): SimWorld {
  const floors = nav.levels;
  const gridOf = new Map(floors.map((grid) => [grid.levelId, grid]));
  const floorOf = new Map<string, string>();
  for (const level of model.levels) {
    floorOf.set(level.id, level.kind === 'floor' ? level.id : (level.onTopOf ?? level.id));
  }
  const walkableCells = new Map<string, Uint32Array>();
  for (const grid of floors) {
    const cells: number[] = [];
    grid.walkable.forEach((value, cell) => value && cells.push(cell));
    walkableCells.set(grid.levelId, Uint32Array.from(cells));
  }
  const totalCells = floors.reduce((sum, grid) => sum + walkableCells.get(grid.levelId)!.length, 0);

  const snap = (target: Target, maxDistance = 10): Target | null => {
    const levelId = floorOf.get(target.levelId) ?? target.levelId;
    const grid = gridOf.get(levelId);
    const cell = grid && nearestWalkable(grid, nav.cellSize, target.point, maxDistance);
    return grid && cell != null ? { levelId, point: cellCenter(grid, nav.cellSize, cell) } : null;
  };

  const places: Place[] = [];
  for (const area of model.areas) {
    if (!area.name) continue;
    const target = snap({ levelId: area.levelId, point: ringCentroid(area.polygon[0]!) }, 6);
    if (target) places.push({ ...target, name: area.name });
  }

  const randomPoint = (random: Random, levelId?: string): Target => {
    let grid: LevelGrid | undefined;
    if (levelId) grid = gridOf.get(levelId);
    else {
      // Weighted by walkable area, so big floors get more people.
      let pick = random.int(totalCells);
      for (const candidate of floors) {
        const count = walkableCells.get(candidate.levelId)!.length;
        if (pick < count) {
          grid = candidate;
          break;
        }
        pick -= count;
      }
    }
    if (!grid) throw new Error(`no walkable floor ${levelId ?? ''}`);
    const cells = walkableCells.get(grid.levelId)!;
    return {
      levelId: grid.levelId,
      point: cellCenter(grid, nav.cellSize, cells[random.int(cells.length)]!),
    };
  };

  return {
    model,
    nav,
    floors,
    places,
    snap,
    randomPoint,
    randomPlace(random, levelId) {
      const candidates = levelId ? places.filter((p) => p.levelId === levelId) : places;
      return candidates.length ? random.pick(candidates) : randomPoint(random, levelId);
    },
    near(random, target, radius) {
      for (let attempt = 0; attempt < 20; attempt++) {
        const angle = random.range(0, 2 * Math.PI);
        const distance = radius * Math.sqrt(random.next());
        const candidate = snap(
          {
            levelId: target.levelId,
            point: [
              target.point[0] + Math.cos(angle) * distance,
              target.point[1] + Math.sin(angle) * distance,
            ],
          },
          1,
        );
        if (candidate) return candidate;
      }
      return snap(target) ?? target;
    },
  };
}
