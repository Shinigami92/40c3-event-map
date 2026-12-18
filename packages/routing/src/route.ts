import type { Point2D } from '@event-map/venue-model';
import {
  landmarkNear,
  landmarksVia,
  type LandmarkIndex,
  type LandmarkOptions,
} from './landmarks.ts';
import {
  cellCenter,
  cellOf,
  levelOfNode,
  nearestWalkable,
  type LevelGrid,
  type NavGrid,
  type Portal,
} from './nav-grid.ts';

export interface RouteEndpoint {
  /** A floor level ID (intermediate levels must be mapped to their floor by the caller). */
  levelId: string;
  point: Point2D;
}

export interface RouteLeg {
  levelId: string;
  points: Point2D[];
  lengthMeters: number;
}

export type RouteTransition = {
  fromLevelId: string;
  toLevelId: string;
  /** Where the staircase or elevator is. */
  point: Point2D;
  direction: 'up' | 'down';
} & (
  | { kind: 'stairs' }
  | {
      kind: 'elevator';
      elevatorId: string;
      name: string;
      /** Expected wait for the car, then the ride, in seconds (estimates). */
      waitSeconds: number;
      rideSeconds: number;
    }
);

export interface Route {
  /** Avoids all steps (see `RouteOptions.stepFree`). */
  stepFree: boolean;
  legs: RouteLeg[];
  transitions: RouteTransition[];
  lengthMeters: number;
  durationSeconds: number;
}

export type RouteResult =
  | { ok: true; route: Route }
  | { ok: false; reason: 'start-off-map' | 'destination-off-map' | 'unreachable' };

export interface RouteOptions {
  /** How far start and destination may be from walkable floor (metres). */
  snapDistance?: number;
  /** Walking speed in metres per second. */
  walkingSpeed?: number;
  /** Extra seconds per metre of altitude on stairs. */
  secondsPerClimbMeter?: number;
  /** No stairs at all: neither staircases nor steps on a floor. */
  stepFree?: boolean;
  /**
   * Allow elevators. They are inferred from public data and may be locked or
   * staff-operated, so the user opts in.
   */
  elevators?: boolean;
}

const SQRT2 = Math.SQRT2;

/** Reusable search buffers per grid, so repeated searches do not reallocate megabytes. */
const buffers = new WeakMap<NavGrid, { g: Float32Array; parent: Int32Array; closed: Uint8Array }>();

class MinHeap {
  #nodes: number[] = [];
  #keys: number[] = [];
  get size() {
    return this.#nodes.length;
  }
  push(node: number, key: number) {
    const nodes = this.#nodes;
    const keys = this.#keys;
    let i = nodes.length;
    nodes.push(node);
    keys.push(key);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent]! <= key) break;
      nodes[i] = nodes[parent]!;
      keys[i] = keys[parent]!;
      i = parent;
    }
    nodes[i] = node;
    keys[i] = key;
  }
  pop(): number {
    const nodes = this.#nodes;
    const keys = this.#keys;
    const top = nodes[0]!;
    const lastNode = nodes.pop()!;
    const lastKey = keys.pop()!;
    if (nodes.length > 0) {
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        if (left >= nodes.length) break;
        const right = left + 1;
        const child = right < nodes.length && keys[right]! < keys[left]! ? right : left;
        if (keys[child]! >= lastKey) break;
        nodes[i] = nodes[child]!;
        keys[i] = keys[child]!;
        i = child;
      }
      nodes[i] = lastNode;
      keys[i] = lastKey;
    }
    return top;
  }
}

/** True if a straight line between two points only crosses walkable cells. */
export function lineOfSight(
  grid: LevelGrid,
  cellSize: number,
  a: Point2D,
  b: Point2D,
  mask: Uint8Array = grid.walkable,
): boolean {
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(distance / (cellSize / 3)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cell = cellOf(grid, cellSize, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (cell === null || !mask[cell]) return false;
  }
  return true;
}

/** Removes grid zigzag: keeps only the points needed to stay on walkable cells. */
export function smoothPath(
  grid: LevelGrid,
  cellSize: number,
  points: Point2D[],
  mask: Uint8Array = grid.walkable,
): Point2D[] {
  if (points.length <= 2) return points;
  const result: Point2D[] = [points[0]!];
  let anchor = 0;
  while (anchor < points.length - 1) {
    let next = anchor + 1;
    while (
      next + 1 < points.length &&
      lineOfSight(grid, cellSize, points[anchor]!, points[next + 1]!, mask)
    ) {
      next++;
    }
    result.push(points[next]!);
    anchor = next;
  }
  return result;
}

const pathLength = (points: readonly Point2D[]) =>
  points.reduce(
    (sum, p, i) =>
      i === 0 ? 0 : sum + Math.hypot(p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]),
    0,
  );

/**
 * Finds a walking route with A* over the navigation grid. Runs on the device: start and
 * destination never leave it.
 */
export function findRoute(
  nav: NavGrid,
  from: RouteEndpoint,
  to: RouteEndpoint,
  options: RouteOptions = {},
): RouteResult {
  const {
    snapDistance = 15,
    walkingSpeed = 1.2,
    secondsPerClimbMeter = 4,
    stepFree = false,
    elevators = false,
  } = options;
  const cs = nav.cellSize;
  const maskOf = (grid: LevelGrid) => (stepFree ? grid.stepFree : grid.walkable);
  const startGrid = nav.levels.find((l) => l.levelId === from.levelId);
  const goalGrid = nav.levels.find((l) => l.levelId === to.levelId);
  const startCell =
    startGrid && nearestWalkable(startGrid, cs, from.point, snapDistance, maskOf(startGrid));
  if (!startGrid || startCell == null) return { ok: false, reason: 'start-off-map' };
  const goalCell =
    goalGrid && nearestWalkable(goalGrid, cs, to.point, snapDistance, maskOf(goalGrid));
  if (!goalGrid || goalCell == null) return { ok: false, reason: 'destination-off-map' };

  const start = startGrid.offset + startCell;
  const goal = goalGrid.offset + goalCell;
  const [goalX, goalY] = cellCenter(goalGrid, cs, goalCell);

  let buffer = buffers.get(nav);
  if (!buffer) {
    buffer = {
      g: new Float32Array(nav.nodeCount),
      parent: new Int32Array(nav.nodeCount),
      closed: new Uint8Array(nav.nodeCount),
    };
    buffers.set(nav, buffer);
  }
  const { g, parent, closed } = buffer;
  g.fill(Infinity);
  parent.fill(-1);
  closed.fill(0);

  // Octile distance in metres; ignores level changes, so it never overestimates.
  const heuristic = (x: number, y: number) => {
    const dx = Math.abs(x - goalX);
    const dy = Math.abs(y - goalY);
    return Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
  };

  const open = new MinHeap();
  g[start] = 0;
  const [sx, sy] = cellCenter(startGrid, cs, startCell);
  open.push(start, heuristic(sx, sy));
  const portalUsed = new Map<number, Portal>();

  let found = false;
  while (open.size > 0) {
    const node = open.pop();
    if (closed[node]) continue;
    closed[node] = 1;
    if (node === goal) {
      found = true;
      break;
    }
    const grid = levelOfNode(nav, node);
    const mask = maskOf(grid);
    const cell = node - grid.offset;
    const col = cell % grid.width;
    const row = (cell - col) / grid.width;
    const base = g[node]!;

    const relax = (next: number, cost: number, x: number, y: number, portal?: Portal) => {
      if (closed[next]) return;
      const tentative = base + cost;
      if (tentative < g[next]!) {
        g[next] = tentative;
        parent[next] = node;
        if (portal) portalUsed.set(next, portal);
        else portalUsed.delete(next);
        open.push(next, tentative + heuristic(x, y));
      }
    };

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const c = col + dx;
        const r = row + dy;
        if (c < 0 || r < 0 || c >= grid.width || r >= grid.height) continue;
        if (!mask[r * grid.width + c]) continue;
        // No cutting corners past obstacles.
        if (dx !== 0 && dy !== 0) {
          if (!mask[row * grid.width + c] || !mask[r * grid.width + col]) continue;
        }
        relax(
          grid.offset + r * grid.width + c,
          dx !== 0 && dy !== 0 ? cs * SQRT2 : cs,
          grid.originX + (c + 0.5) * cs,
          grid.originY + (r + 0.5) * cs,
        );
      }
    }
    for (const edge of nav.portalsByNode.get(node) ?? []) {
      if (edge.portal.kind === 'stairs' ? stepFree : !elevators) continue;
      const target = levelOfNode(nav, edge.to);
      const [x, y] = cellCenter(target, cs, edge.to - target.offset);
      relax(edge.to, edge.cost, x, y, edge.portal);
    }
  }
  if (!found) return { ok: false, reason: 'unreachable' };

  // Walk back from the goal, splitting into one leg per floor.
  const nodes: number[] = [];
  for (let n = goal; n !== -1; n = parent[n]!) nodes.push(n);
  nodes.reverse();

  const rawLegs: { grid: LevelGrid; points: Point2D[] }[] = [];
  const transitions: RouteTransition[] = [];
  let climbMeters = 0;
  let portalMeters = 0;
  let elevatorSeconds = 0;
  let current: { grid: LevelGrid; points: Point2D[] } | null = null;
  for (const node of nodes) {
    const grid = levelOfNode(nav, node);
    const point = cellCenter(grid, cs, node - grid.offset);
    if (current && current.grid !== grid) {
      const portal = portalUsed.get(node)!;
      const common = {
        fromLevelId: current.grid.levelId,
        toLevelId: grid.levelId,
        point: portal.point,
        direction:
          grid.baseAltitude > current.grid.baseAltitude ? ('up' as const) : ('down' as const),
      };
      if (portal.kind === 'stairs') {
        transitions.push({ ...common, kind: 'stairs' });
        climbMeters += portal.climbMeters;
      } else {
        transitions.push({
          ...common,
          kind: 'elevator',
          elevatorId: portal.elevatorId,
          name: portal.name,
          waitSeconds: portal.waitSeconds,
          rideSeconds: portal.seconds - portal.waitSeconds,
        });
        elevatorSeconds += portal.seconds;
      }
      portalMeters += portal.horizontalMeters;
      rawLegs.push(current);
      current = null;
    }
    if (!current) current = { grid, points: [] };
    current.points.push(point);
  }
  rawLegs.push(current!);

  // Start and end at the real points, not the cell centres they were snapped to; smooth
  // afterwards so that no kink remains next to them.
  rawLegs[0]!.points.unshift(from.point);
  rawLegs.at(-1)!.points.push(to.point);
  const legs: RouteLeg[] = rawLegs.map(({ grid, points }) => {
    const smoothed = smoothPath(grid, cs, points, maskOf(grid));
    return { levelId: grid.levelId, points: smoothed, lengthMeters: pathLength(smoothed) };
  });

  const lengthMeters = legs.reduce((sum, leg) => sum + leg.lengthMeters, 0) + portalMeters;
  return {
    ok: true,
    route: {
      stepFree,
      legs,
      transitions,
      lengthMeters,
      durationSeconds:
        lengthMeters / walkingSpeed + climbMeters * secondsPerClimbMeter + elevatorSeconds,
    },
  };
}

export type RouteStep =
  | {
      kind: 'walk';
      levelId: string;
      meters: number;
      start: Point2D;
      /** Prominent places passed on the way (with landmarks only). */
      via?: string[];
    }
  | {
      kind: 'stairs';
      direction: 'up' | 'down';
      fromLevelId: string;
      toLevelId: string;
      point: Point2D;
      /** The place where the staircase starts (with landmarks only). */
      near?: string;
    }
  | {
      kind: 'elevator';
      direction: 'up' | 'down';
      fromLevelId: string;
      toLevelId: string;
      point: Point2D;
      name: string;
    };

/**
 * Turns a route into steps: walk on a floor, take the stairs or elevator, walk on… With
 * `landmarks`, walks name the places they pass and staircases the place they start at.
 */
export function routeSteps(
  route: Route,
  landmarks?: LandmarkIndex,
  options?: LandmarkOptions,
): RouteStep[] {
  const steps: RouteStep[] = [];
  route.legs.forEach((leg, i) => {
    if (leg.lengthMeters >= 1) {
      const via = landmarks
        ? landmarksVia(landmarks, leg.levelId, leg.points, options).map((l) => l.name)
        : [];
      steps.push({
        kind: 'walk',
        levelId: leg.levelId,
        meters: leg.lengthMeters,
        start: leg.points[0]!,
        ...(via.length ? { via } : {}),
      });
    }
    const transition = route.transitions[i];
    if (transition) {
      const step = {
        direction: transition.direction,
        fromLevelId: transition.fromLevelId,
        toLevelId: transition.toLevelId,
        point: transition.point,
      };
      if (transition.kind === 'elevator') {
        steps.push({ ...step, kind: 'elevator', name: transition.name });
      } else {
        const near =
          landmarks && landmarkNear(landmarks, transition.fromLevelId, transition.point, options);
        steps.push({ ...step, kind: 'stairs', ...(near ? { near: near.name } : {}) });
      }
    }
  });
  return steps;
}
