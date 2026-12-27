import type { LineString, Point2D, Polygon, VenueLevel, VenueModel } from '@event-map/venue-model';

/*
 * Navigation grid built from the venue model, entirely on the device.
 *
 * Walkable = the level's floor area minus obstacles, columns, holes and line obstacles.
 * Floors are connected where staircases are: c3nav models stairs between two floors as an
 * intermediate level ("Level 0 → 1") on top of the lower floor.
 *
 * Step-free routes use a second mask that also blocks the stair lines drawn on a floor
 * (steps within a floor), never take staircases, and change floors only by elevator, which
 * the caller has to allow: elevators are inferred from public data and may be locked.
 *
 * Known limits with public c3nav data: walls and doors are not public, so routes can cross
 * walls.
 */

export interface LevelGrid {
  levelId: string;
  baseAltitude: number;
  /** Venue coordinates of the lower-left corner of cell (0, 0). */
  originX: number;
  originY: number;
  width: number;
  height: number;
  /** 1 = walkable, row-major, `y * width + x`. */
  walkable: Uint8Array;
  /** Like `walkable`, but steps on this floor (stair lines) block the way. */
  stepFree: Uint8Array;
  /**
   * Where a counted step may lead (`constrainStep`): the floor without what is taller than
   * `lowObstacleHeight`, tall lines and holes. Tables and columns do not block here: they
   * are smaller than the error of the position, so a user who seems to walk into one is in
   * the aisle next to it.
   */
  passable: Uint8Array;
  /** Index of this level's first cell in the combined node space. */
  offset: number;
}

interface PortalBase {
  /** Combined node indices on the lower and upper floor. */
  lower: number;
  upper: number;
  /** Cost between them, in metre equivalents (climbing and waiting are weighted). */
  cost: number;
  /** Horizontal walking distance, in metres. */
  horizontalMeters: number;
  /** Altitude difference between the floors, in metres. */
  climbMeters: number;
  /** Where the staircase or elevator is, for drawing and instructions. */
  point: Point2D;
}

export interface StairsPortal extends PortalBase {
  kind: 'stairs';
  viaLevelId: string;
  /** The two ends of the staircase or escalator; the data does not say which one is up. */
  ends: [Point2D, Point2D];
}

export interface ElevatorPortal extends PortalBase {
  kind: 'elevator';
  elevatorId: string;
  name: string;
  /** Waiting and riding time, in seconds. */
  seconds: number;
  /** Of that, the expected wait for the car. */
  waitSeconds: number;
}

export type Portal = StairsPortal | ElevatorPortal;

export interface NavGrid {
  cellSize: number;
  levels: LevelGrid[];
  portals: Portal[];
  /** Portal edges per node index, both directions. */
  portalsByNode: Map<number, { to: number; cost: number; portal: Portal }[]>;
  nodeCount: number;
}

export interface NavGridOptions {
  /** Cell size in metres. */
  cellSize?: number;
  /** How far a staircase may be from walkable floor to connect it (metres). */
  portalSnapDistance?: number;
  /** Stair lines closer than this belong to the same staircase (metres). */
  staircaseClusterDistance?: number;
  /** Extra cost per metre of altitude when taking stairs, in metre equivalents. */
  climbCostPerMeter?: number;
  /** How far an elevator may be from step-free floor to connect it (metres). */
  elevatorSnapDistance?: number;
  /** Expected wait for an elevator, in seconds. */
  elevatorWaitSeconds?: number;
  /** Riding time per metre of altitude, in seconds. */
  elevatorSecondsPerMeter?: number;
  /** Walking speed used to weigh waiting time against distance (m/s). */
  walkingSpeed?: number;
  /** Closed-off floor smaller than this is left out (square metres), see `clearPockets`. */
  minPocketArea?: number;
  /** Obstacles up to this height do not stop counted steps (metres), see `passable`. */
  lowObstacleHeight?: number;
}

const DEFAULTS: Required<NavGridOptions> = {
  cellSize: 0.5,
  portalSnapDistance: 12,
  staircaseClusterDistance: 4,
  climbCostPerMeter: 6,
  elevatorSnapDistance: 8,
  elevatorWaitSeconds: 45,
  elevatorSecondsPerMeter: 1.5,
  walkingSpeed: 1.2,
  minPocketArea: 25,
  lowObstacleHeight: 1.3,
};

/**
 * Width used to block a stair line in the step-free mask. Wide enough that the blocked
 * cells form a closed barrier for 8-neighbour moves without corner cutting.
 */
const STEP_LINE_WIDTH = 0.3;

/** Fills `mask` cells whose centres lie inside `polygon` (even-odd, holes respected). */
function rasterizePolygon(grid: LevelGrid, cellSize: number, polygon: Polygon, value: 0 | 1) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const ring of polygon) {
    for (const [, y] of ring) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const rowStart = Math.max(0, Math.floor((minY - grid.originY) / cellSize));
  const rowEnd = Math.min(grid.height - 1, Math.ceil((maxY - grid.originY) / cellSize));
  const crossings: number[] = [];
  for (let row = rowStart; row <= rowEnd; row++) {
    const y = grid.originY + (row + 0.5) * cellSize;
    crossings.length = 0;
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!;
        const [xj, yj] = ring[j]!;
        if (yi > y !== yj > y) crossings.push(xi + ((y - yi) / (yj - yi)) * (xj - xi));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil((crossings[k]! - grid.originX) / cellSize - 0.5));
      const to = Math.min(
        grid.width - 1,
        Math.floor((crossings[k + 1]! - grid.originX) / cellSize - 0.5),
      );
      grid.walkable.fill(value, row * grid.width + from, row * grid.width + to + 1);
    }
  }
}

/** Blocks cells within `width / 2` of a line. */
function rasterizeLine(grid: LevelGrid, cellSize: number, line: LineString, width: number) {
  const radius = width / 2 + cellSize / 2;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i]!;
    const [bx, by] = line[i + 1]!;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - radius - grid.originX) / cellSize));
    const x1 = Math.min(
      grid.width - 1,
      Math.ceil((Math.max(ax, bx) + radius - grid.originX) / cellSize),
    );
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - radius - grid.originY) / cellSize));
    const y1 = Math.min(
      grid.height - 1,
      Math.ceil((Math.max(ay, by) + radius - grid.originY) / cellSize),
    );
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    for (let row = y0; row <= y1; row++) {
      const py = grid.originY + (row + 0.5) * cellSize;
      for (let col = x0; col <= x1; col++) {
        const px = grid.originX + (col + 0.5) * cellSize;
        const t =
          lengthSquared === 0
            ? 0
            : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
        if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= radius) {
          grid.walkable[row * grid.width + col] = 0;
        }
      }
    }
  }
}

export function cellOf(grid: LevelGrid, cellSize: number, [x, y]: Point2D): number | null {
  const col = Math.floor((x - grid.originX) / cellSize);
  const row = Math.floor((y - grid.originY) / cellSize);
  if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return null;
  return row * grid.width + col;
}

export function cellCenter(grid: LevelGrid, cellSize: number, cell: number): Point2D {
  const col = cell % grid.width;
  const row = Math.floor(cell / grid.width);
  return [grid.originX + (col + 0.5) * cellSize, grid.originY + (row + 0.5) * cellSize];
}

/** The nearest walkable cell within `maxDistance` metres, searching outwards in rings. */
export function nearestWalkable(
  grid: LevelGrid,
  cellSize: number,
  point: Point2D,
  maxDistance: number,
  mask: Uint8Array = grid.walkable,
): number | null {
  const col = Math.floor((point[0] - grid.originX) / cellSize);
  const row = Math.floor((point[1] - grid.originY) / cellSize);
  const maxRing = Math.ceil(maxDistance / cellSize);
  let best: { cell: number; distance: number } | null = null;
  for (let ring = 0; ring <= maxRing; ring++) {
    // Cells in ring r are at least (r - 1) cells away; stop once nothing closer can follow.
    if (best && (ring - 1) * cellSize > best.distance) break;
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const c = col + dx;
        const r = row + dy;
        if (c < 0 || r < 0 || c >= grid.width || r >= grid.height) continue;
        const cell = r * grid.width + c;
        if (!mask[cell]) continue;
        const [cx, cy] = cellCenter(grid, cellSize, cell);
        const distance = Math.hypot(cx - point[0], cy - point[1]);
        if (distance <= maxDistance && (!best || distance < best.distance))
          best = { cell, distance };
      }
    }
  }
  return best?.cell ?? null;
}

/**
 * Clears closed-off pockets smaller than `minCells`: gaps between tables, a booth without an
 * opening in the data. Nobody can walk out of them, so a place that snapped into one would be
 * unreachable; without the pocket it snaps to the floor next to it. Cells count as connected
 * by their edges, which is what routes without corner cutting need.
 */
export function clearPockets(mask: Uint8Array, width: number, minCells: number) {
  const seen = new Uint8Array(mask.length);
  const pocket: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    seen[start] = 1;
    pocket.length = 0;
    pocket.push(start);
    for (let i = 0; i < pocket.length; i++) {
      const cell = pocket[i]!;
      const col = cell % width;
      if (col > 0) visit(cell - 1);
      if (col < width - 1) visit(cell + 1);
      if (cell >= width) visit(cell - width);
      if (cell + width < mask.length) visit(cell + width);
    }
    if (pocket.length < minCells) for (const cell of pocket) mask[cell] = 0;
  }
  function visit(cell: number) {
    if (!mask[cell] || seen[cell]) return;
    seen[cell] = 1;
    pocket.push(cell);
  }
}

/** The two points of a staircase that are farthest apart. */
function farthestPair(points: readonly Point2D[]): [Point2D, Point2D] {
  let best: [Point2D, Point2D] = [points[0]!, points[0]!];
  let bestDistance = 0;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const [a, b] = [points[i]!, points[j]!];
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (distance > bestDistance) [best, bestDistance] = [[a, b], distance];
    }
  }
  return best;
}

/** Groups stair lines into staircases (8-connected cells of `distance` size). */
function clusterStairs(lines: readonly LineString[], distance: number): Point2D[][] {
  const cells = new Map<string, Point2D[]>();
  for (const line of lines) {
    for (const point of line) {
      const key = `${Math.floor(point[0] / distance)},${Math.floor(point[1] / distance)}`;
      let bucket = cells.get(key);
      if (!bucket) cells.set(key, (bucket = []));
      bucket.push(point);
    }
  }
  const seen = new Set<string>();
  const clusters: Point2D[][] = [];
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const cluster: Point2D[] = [];
    const queue = [start];
    while (queue.length) {
      const key = queue.pop()!;
      cluster.push(...cells.get(key)!);
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const next = `${cx + dx},${cy + dy}`;
          if (!seen.has(next) && cells.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}

export function buildNavGrid(model: VenueModel, options: NavGridOptions = {}): NavGrid {
  const o = { ...DEFAULTS, ...options };
  const cs = o.cellSize;
  const floors = model.levels
    .filter((level) => level.kind === 'floor')
    .sort((a, b) => a.baseAltitude - b.baseAltitude);
  const on = <T extends { levelId: string }>(items: readonly T[], levelId: string) =>
    items.filter((item) => item.levelId === levelId);

  const levels: LevelGrid[] = [];
  let offset = 0;
  for (const level of floors) {
    const floorPolygons = on(model.floors, level.id).map((f) => f.polygon);
    const points = floorPolygons.flatMap((polygon) => polygon[0]!);
    if (points.length === 0) continue;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const originX = Math.floor(Math.min(...xs)) - cs;
    const originY = Math.floor(Math.min(...ys)) - cs;
    const width = Math.ceil((Math.max(...xs) - originX) / cs) + 2;
    const height = Math.ceil((Math.max(...ys) - originY) / cs) + 2;
    const grid: LevelGrid = {
      levelId: level.id,
      baseAltitude: level.baseAltitude,
      originX,
      originY,
      width,
      height,
      walkable: new Uint8Array(width * height),
      stepFree: new Uint8Array(0),
      passable: new Uint8Array(0),
      offset,
    };
    for (const polygon of floorPolygons) rasterizePolygon(grid, cs, polygon, 1);
    const isLow = (item: { height: number }) => item.height <= o.lowObstacleHeight;
    const obstacles = on(model.obstacles, level.id);
    const lines = on(model.lineObstacles, level.id);
    // First what also stops counted steps (`passable`), then the rest.
    for (const item of [...obstacles.filter((i) => !isLow(i)), ...on(model.holes, level.id)]) {
      rasterizePolygon(grid, cs, item.polygon, 0);
    }
    for (const item of lines.filter((i) => !isLow(i))) {
      rasterizeLine(grid, cs, item.line, item.width);
    }
    grid.passable = new Uint8Array(grid.walkable);
    for (const item of [...obstacles.filter(isLow), ...on(model.columns, level.id)]) {
      rasterizePolygon(grid, cs, item.polygon, 0);
    }
    for (const item of lines.filter(isLow)) rasterizeLine(grid, cs, item.line, item.width);
    const walkable = grid.walkable;
    grid.walkable = new Uint8Array(walkable);
    for (const stair of on(model.stairs, level.id)) {
      rasterizeLine(grid, cs, stair.line, STEP_LINE_WIDTH);
    }
    grid.stepFree = grid.walkable;
    grid.walkable = walkable;
    clearPockets(grid.walkable, width, o.minPocketArea / (cs * cs));
    // Not the step-free pockets: a small platform with steps around it has no step-free route.
    for (let cell = 0; cell < walkable.length; cell++) {
      if (!walkable[cell]) grid.stepFree[cell] = 0;
    }
    levels.push(grid);
    offset += width * height;
  }

  const gridOf = new Map(levels.map((grid) => [grid.levelId, grid]));
  const portals: Portal[] = [];
  const floorIndex = new Map(floors.map((level, i) => [level.id, i]));
  const intermediates = model.levels.filter(
    (level): level is VenueLevel & { onTopOf: string } =>
      level.kind === 'intermediate' && level.onTopOf !== undefined,
  );
  for (const intermediate of intermediates) {
    const lowerIndex = floorIndex.get(intermediate.onTopOf);
    if (lowerIndex === undefined) continue;
    const lowerLevel = floors[lowerIndex]!;
    // The first floor above the stairs, not above the floor they start on: "Level 0 → 1" of
    // 40C3 passes the mezzanine "Z" (3.5 m) that lies between the two.
    const upperLevel = floors
      .slice(lowerIndex + 1)
      .find((floor) => floor.baseAltitude > intermediate.baseAltitude);
    const lower = gridOf.get(lowerLevel.id);
    const upper = upperLevel && gridOf.get(upperLevel.id);
    if (!lower || !upper || !upperLevel) continue;
    const staircases = clusterStairs(
      on(model.stairs, intermediate.id).map((s) => s.line),
      o.staircaseClusterDistance,
    );
    for (const staircase of staircases) {
      const xs = staircase.map((p) => p[0]);
      const ys = staircase.map((p) => p[1]);
      const point: Point2D = [
        (Math.min(...xs) + Math.max(...xs)) / 2,
        (Math.min(...ys) + Math.max(...ys)) / 2,
      ];
      const lowerCell = nearestWalkable(lower, cs, point, o.portalSnapDistance);
      const upperCell = nearestWalkable(upper, cs, point, o.portalSnapDistance);
      if (lowerCell === null || upperCell === null) continue;
      const extent = Math.hypot(
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      );
      const climb = upperLevel.baseAltitude - lowerLevel.baseAltitude;
      const [lx, ly] = cellCenter(lower, cs, lowerCell);
      const [ux, uy] = cellCenter(upper, cs, upperCell);
      const horizontalMeters =
        Math.hypot(lx - point[0], ly - point[1]) +
        Math.hypot(ux - point[0], uy - point[1]) +
        extent;
      portals.push({
        kind: 'stairs',
        lower: lower.offset + lowerCell,
        upper: upper.offset + upperCell,
        cost: horizontalMeters + climb * o.climbCostPerMeter,
        horizontalMeters,
        climbMeters: climb,
        point,
        viaLevelId: intermediate.id,
        ends: farthestPair(staircase),
      });
    }
  }

  // Elevators: one connection between every two stops (a ride does not stop in between).
  const levelAltitude = new Map(floors.map((level) => [level.id, level.baseAltitude]));
  for (const elevator of model.elevators) {
    const stops = elevator.stops.flatMap((stop) => {
      const grid = gridOf.get(stop.levelId);
      const cell =
        grid && nearestWalkable(grid, cs, stop.point, o.elevatorSnapDistance, grid.stepFree);
      if (!grid || cell == null) return [];
      const [x, y] = cellCenter(grid, cs, cell);
      return [
        {
          grid,
          node: grid.offset + cell,
          walk: Math.hypot(x - stop.point[0], y - stop.point[1]),
          point: stop.point,
        },
      ];
    });
    for (let i = 0; i < stops.length; i++) {
      for (let j = i + 1; j < stops.length; j++) {
        const [a, b] = [stops[i]!, stops[j]!];
        const climb = levelAltitude.get(b.grid.levelId)! - levelAltitude.get(a.grid.levelId)!;
        const seconds = o.elevatorWaitSeconds + Math.abs(climb) * o.elevatorSecondsPerMeter;
        const horizontalMeters = a.walk + b.walk;
        portals.push({
          kind: 'elevator',
          lower: a.node,
          upper: b.node,
          cost: horizontalMeters + seconds * o.walkingSpeed,
          horizontalMeters,
          climbMeters: climb,
          point: a.point,
          elevatorId: elevator.id,
          name: elevator.name,
          seconds,
          waitSeconds: o.elevatorWaitSeconds,
        });
      }
    }
  }

  const portalsByNode = new Map<number, { to: number; cost: number; portal: Portal }[]>();
  const link = (from: number, to: number, portal: Portal) => {
    let list = portalsByNode.get(from);
    if (!list) portalsByNode.set(from, (list = []));
    list.push({ to, cost: portal.cost, portal });
  };
  for (const portal of portals) {
    link(portal.lower, portal.upper, portal);
    link(portal.upper, portal.lower, portal);
  }

  return { cellSize: cs, levels, portals, portalsByNode, nodeCount: offset };
}

/** The level grid containing a combined node index. */
export function levelOfNode(nav: NavGrid, node: number): LevelGrid {
  // Few levels: a linear scan is fine.
  for (let i = nav.levels.length - 1; i >= 0; i--) {
    if (node >= nav.levels[i]!.offset) return nav.levels[i]!;
  }
  throw new Error(`node ${node} out of range`);
}
