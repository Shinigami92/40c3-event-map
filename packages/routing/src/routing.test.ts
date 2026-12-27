import type { Polygon, VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { buildNavGrid, clearPockets } from './nav-grid.ts';
import { buildLandmarks } from './landmarks.ts';
import { findRoute, routeSteps } from './route.ts';
import { matchLift, matchRide } from './ride.ts';

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ],
];

const level = (id: string, baseAltitude: number, extra: object = {}) => ({
  id,
  shortLabel: id,
  name: id,
  baseAltitude,
  defaultHeight: 4,
  kind: 'floor' as const,
  order: baseAltitude,
  ...extra,
});

/**
 * L0 and L1: 40 × 20 m each, with a wall on L0 at x = 19–21 leaving a gap at y > 15.
 * A staircase (intermediate level L01) connects L0 and L1 near (10, 18).
 * L1 has a step across x = 25 for y < 14 (a stair line on the floor itself).
 * L2 has no staircase: unreachable, except by the optional elevator (L0, L1, L2).
 */
const model = ({ elevator = false } = {}): VenueModel => ({
  schemaVersion: 1,
  id: 'test',
  name: 'Test',
  source: { kind: 'c3nav', instance: 'x', fetchedAt: 'x', license: null, notes: [] },
  levels: [
    level('L0', 0),
    level('L01', 1, { kind: 'intermediate', onTopOf: 'L0' }),
    level('L1', 5),
    level('L2', 10),
  ],
  floors: [
    { id: 'f0', levelId: 'L0', polygon: rect(0, 0, 40, 20), synthetic: true },
    { id: 'f1', levelId: 'L1', polygon: rect(0, 0, 40, 20), synthetic: true },
    { id: 'f2', levelId: 'L2', polygon: rect(100, 0, 120, 20), synthetic: true },
  ],
  spaces: [],
  areas: [],
  obstacles: [{ id: 'wall', levelId: 'L0', polygon: rect(19, 0, 21, 15), altitude: 0, height: 3 }],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [
    {
      id: 's1',
      levelId: 'L01',
      line: [
        [9, 17],
        [11, 17],
      ],
    },
    {
      id: 's2',
      levelId: 'L01',
      line: [
        [9, 18],
        [11, 18],
      ],
    },
    {
      id: 's3',
      levelId: 'L01',
      line: [
        [9, 19],
        [11, 19],
      ],
    },
    {
      id: 'step',
      levelId: 'L1',
      line: [
        [25, 0],
        [25, 14],
      ],
    },
  ],
  pois: [],
  elevators: elevator
    ? [
        {
          id: 'e1',
          name: 'Lift A',
          stops: [
            { levelId: 'L0', point: [38, 2] },
            { levelId: 'L1', point: [38, 2] },
            { levelId: 'L2', point: [101, 1] },
          ],
          confirmed: false,
        },
      ]
    : [],
  labels: [],
  aliases: {},
});

describe('buildNavGrid', () => {
  it('marks floors walkable, obstacles not, and links floors at staircases', () => {
    const nav = buildNavGrid(model());
    expect(nav.levels.map((l) => l.levelId)).toEqual(['L0', 'L1', 'L2']);
    const l0 = nav.levels[0]!;
    const at = (x: number, y: number) =>
      l0.walkable[
        Math.floor((y - l0.originY) / nav.cellSize) * l0.width +
          Math.floor((x - l0.originX) / nav.cellSize)
      ];
    expect(at(5, 5)).toBe(1);
    expect(at(20, 5)).toBe(0);
    expect(at(-0.3, 5)).toBe(0); // grid margin outside the floor
    expect(nav.portals).toHaveLength(1);
    expect(nav.portals[0]).toMatchObject({ point: [10, 18], climbMeters: 5, viaLevelId: 'L01' });
  });
});

describe('findRoute', () => {
  const nav = buildNavGrid(model());

  it('walks around obstacles and keeps the path short', () => {
    const result = findRoute(
      nav,
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L0', point: [35, 5] },
    );
    if (!result.ok) throw new Error(result.reason);
    const [leg] = result.route.legs;
    expect(result.route.legs).toHaveLength(1);
    expect(Math.max(...leg!.points.map((p) => p[1]))).toBeGreaterThan(15); // through the gap
    expect(leg!.points.length).toBeLessThanOrEqual(6); // smoothed, not a staircase of cells
    expect(result.route.lengthMeters).toBeGreaterThan(30);
    expect(result.route.lengthMeters).toBeLessThan(45);
  });

  it('uses a straight line where nothing is in the way', () => {
    const result = findRoute(
      nav,
      { levelId: 'L1', point: [5, 5] },
      { levelId: 'L1', point: [35, 5] },
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.route.lengthMeters).toBeCloseTo(30, 0);
  });

  it('changes floors over the staircase', () => {
    const result = findRoute(
      nav,
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L1', point: [35, 5] },
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.route.legs.map((l) => l.levelId)).toEqual(['L0', 'L1']);
    expect(result.route.transitions).toEqual([
      { fromLevelId: 'L0', toLevelId: 'L1', point: [10, 18], direction: 'up', kind: 'stairs' },
    ]);
    expect(result.route.legs[0]!.points[0]).toEqual([5, 5]);
    expect(result.route.legs[1]!.points.at(-1)).toEqual([35, 5]);
    // 5 m of climbing adds time on top of walking.
    expect(result.route.durationSeconds).toBeGreaterThan(result.route.lengthMeters / 1.2);
  });

  it('reports unreachable destinations and points off the map', () => {
    expect(
      findRoute(nav, { levelId: 'L0', point: [5, 5] }, { levelId: 'L2', point: [110, 10] }),
    ).toEqual({ ok: false, reason: 'unreachable' });
    expect(
      findRoute(nav, { levelId: 'L0', point: [500, 500] }, { levelId: 'L0', point: [5, 5] }),
    ).toEqual({ ok: false, reason: 'start-off-map' });
    expect(
      findRoute(nav, { levelId: 'L0', point: [5, 5] }, { levelId: 'nope', point: [5, 5] }),
    ).toEqual({ ok: false, reason: 'destination-off-map' });
  });

  it('snaps points inside obstacles to the nearest walkable spot', () => {
    const result = findRoute(
      nav,
      { levelId: 'L0', point: [20, 5] },
      { levelId: 'L0', point: [5, 5] },
    );
    expect(result.ok).toBe(true);
  });
});

describe('routeSteps', () => {
  it('alternates walking and stairs', () => {
    const nav = buildNavGrid(model());
    const result = findRoute(
      nav,
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L1', point: [35, 5] },
    );
    if (!result.ok) throw new Error(result.reason);
    expect(
      routeSteps(result.route).map((s) => [s.kind, 'levelId' in s ? s.levelId : s.toLevelId]),
    ).toEqual([
      ['walk', 'L0'],
      ['stairs', 'L1'],
      ['walk', 'L1'],
    ]);
  });
});

describe('routeSteps with landmarks', () => {
  it('names the places a walk passes and where the stairs start', () => {
    const base = model();
    const venue: VenueModel = {
      ...base,
      areas: [
        { id: 'lobby', levelId: 'L0', name: 'Lobby', groups: [], polygon: rect(6, 11, 9, 13) },
        { id: 'well', levelId: 'L0', name: 'Stairwell', groups: [], polygon: rect(8, 16, 12, 20) },
      ],
      labels: [
        {
          locationId: 'lobby',
          levelId: 'L0',
          point: [7, 12],
          text: 'Lobby',
          minZoom: 1,
          maxZoom: 10,
          fontSize: 16,
        },
        {
          locationId: 'well',
          levelId: 'L0',
          point: [10, 18],
          text: 'Stairs',
          minZoom: 1,
          maxZoom: 10,
          fontSize: 16,
        },
        {
          locationId: 'far',
          levelId: 'L0',
          point: [30, 5],
          text: 'Far',
          minZoom: 0,
          maxZoom: 10,
          fontSize: 16,
        },
      ],
    };
    const result = findRoute(
      buildNavGrid(venue),
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L1', point: [35, 5] },
    );
    if (!result.ok) throw new Error(result.reason);
    const [walk, stairs] = routeSteps(result.route, buildLandmarks(venue));
    expect(walk).toMatchObject({ kind: 'walk', via: ['Lobby'] });
    expect(stairs).toMatchObject({ kind: 'stairs', near: 'Stairs' });
    expect(routeSteps(result.route)[0]).not.toHaveProperty('via');
  });
});

describe('step-free routes', () => {
  const nav = buildNavGrid(model({ elevator: true }));
  const L0 = { levelId: 'L0', point: [5, 5] as [number, number] };
  const L1 = { levelId: 'L1', point: [35, 5] as [number, number] };

  it('go around steps on a floor that normal routes cross', () => {
    const from = { levelId: 'L1', point: [5, 5] as [number, number] };
    const normal = findRoute(nav, from, L1);
    const stepFree = findRoute(nav, from, L1, { stepFree: true });
    if (!normal.ok || !stepFree.ok) throw new Error('no route');
    expect(normal.route.lengthMeters).toBeCloseTo(30, 0);
    expect(stepFree.route.stepFree).toBe(true);
    expect(stepFree.route.lengthMeters).toBeGreaterThan(35); // around the end of the step
    const crossings = stepFree.route.legs[0]!.points.filter((p, i, all) => {
      const next = all[i + 1];
      return next && (p[0] - 25) * (next[0] - 25) < 0 && Math.min(p[1], next[1]) < 14;
    });
    expect(crossings).toEqual([]);
  });

  it('never take stairs, and change floors only by elevator when allowed', () => {
    expect(findRoute(nav, L0, L1, { stepFree: true })).toEqual({
      ok: false,
      reason: 'unreachable',
    });
    const result = findRoute(nav, L0, L1, { stepFree: true, elevators: true });
    if (!result.ok) throw new Error(result.reason);
    expect(result.route.transitions).toEqual([
      {
        fromLevelId: 'L0',
        toLevelId: 'L1',
        point: [38, 2],
        direction: 'up',
        kind: 'elevator',
        elevatorId: 'e1',
        name: 'Lift A',
        waitSeconds: 45,
        rideSeconds: 7.5, // 5 m at 1.5 s per metre
      },
    ]);
    // The wait is part of the estimate.
    expect(result.route.durationSeconds).toBeGreaterThan(45);
    expect(routeSteps(result.route).map((s) => s.kind)).toEqual(['walk', 'elevator', 'walk']);
  });

  it('ride directly to a floor several levels away', () => {
    const result = findRoute(nav, L0, { levelId: 'L2', point: [110, 10] }, { elevators: true });
    if (!result.ok) throw new Error(result.reason);
    expect(result.route.transitions.map((t) => [t.kind, t.fromLevelId, t.toLevelId])).toEqual([
      ['elevator', 'L0', 'L2'],
    ]);
  });

  it('do not use elevators unless allowed', () => {
    const result = findRoute(nav, L0, L1);
    if (!result.ok) throw new Error(result.reason);
    expect(result.route.transitions.map((t) => t.kind)).toEqual(['stairs']);
    expect(findRoute(nav, L0, { levelId: 'L2', point: [110, 10] })).toEqual({
      ok: false,
      reason: 'unreachable',
    });
  });
});

describe('clearPockets', () => {
  it('clears small closed-off floor and keeps the rest', () => {
    const rows = ['1110100', '1110000', '0001000', '1100111', '1100111'];
    const mask = Uint8Array.from(rows.join(''), Number);
    clearPockets(mask, 7, 5);
    const left = rows.map((_, y) => mask.slice(y * 7, y * 7 + 7).join(''));
    // Cells that only touch at a corner do not connect; the block of four is too small.
    expect(left).toEqual(['1110000', '1110000', '0000000', '0000111', '0000111']);
  });

  it('leads to the floor beside a booth without an opening', () => {
    const booth = model();
    const walls = rect(28, 6, 32, 10)[0]!;
    booth.lineObstacles.push({
      id: 'booth',
      levelId: 'L0',
      line: [...walls, walls[0]!],
      width: 0.2,
      altitude: 0,
      height: 2,
    });
    const result = findRoute(
      buildNavGrid(booth),
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L0', point: [30, 8] },
    );
    expect(result.ok).toBe(true);
  });

  it('offers no step-free route to a small platform with steps around it', () => {
    const stage = model();
    const edge = rect(28, 6, 32, 10)[0]!;
    stage.stairs.push({ id: 'stage', levelId: 'L0', line: [...edge, edge[0]!] });
    const from = { levelId: 'L0', point: [25, 18] as [number, number] };
    const to = { levelId: 'L0', point: [30, 8] as [number, number] };
    const grid = buildNavGrid(stage);
    expect(findRoute(grid, from, to).ok).toBe(true);
    expect(findRoute(grid, from, to, { stepFree: true }).ok).toBe(false);
  });
});

describe('a mezzanine between two floors', () => {
  // As at 40C3: "Level 0 → 1" passes the level "Z", which is a floor of its own elsewhere.
  const withMezzanine = (): VenueModel => {
    const base = model();
    return {
      ...base,
      levels: [...base.levels, level('Z', 0.9)],
      floors: [
        ...base.floors,
        { id: 'fz', levelId: 'Z', polygon: rect(0, 0, 40, 20), synthetic: true },
      ],
    };
  };

  it('does not take the stairs that pass it', () => {
    const nav = buildNavGrid(withMezzanine());
    expect(nav.portals).toHaveLength(1);
    const result = findRoute(
      nav,
      { levelId: 'L0', point: [5, 5] },
      { levelId: 'L1', point: [5, 5] },
    );
    expect(result.ok && result.route.transitions.map((t) => t.toLevelId)).toEqual(['L1']);
  });
});

describe('matchRide', () => {
  /** An escalator from (10, 2) to (10, 16), drawn as one line with points along it. */
  const nav = buildNavGrid({
    ...model(),
    stairs: [
      {
        id: 'e',
        levelId: 'L01',
        line: [2, 5, 8, 11, 14, 16].map((y): [number, number] => [10, y]),
      },
    ],
  });

  it('finds the floor and the end the user faced', () => {
    expect(matchRide(nav, 'L0', [12, 3], 'up', 10)).toMatchObject({
      toLevelId: 'L1',
      exit: [10, 16],
    });
    // Down again, facing the other way.
    expect(matchRide(nav, 'L1', [9, 15], 'down', 170)).toMatchObject({
      toLevelId: 'L0',
      exit: [10, 2],
    });
  });

  it('finds nothing without a staircase that way, at that place or in that direction', () => {
    expect(matchRide(nav, 'L0', [12, 3], 'down', 10)).toBeNull();
    expect(matchRide(nav, 'L0', [39, 3], 'up', 10)).toBeNull();
    expect(matchRide(nav, 'L0', [12, 3], 'up', 90)).toBeNull();
    expect(matchRide(nav, 'nope', [12, 3], 'up', 10)).toBeNull();
  });
});

describe('matchLift', () => {
  const nav = buildNavGrid(model({ elevator: true }));
  const { portals } = nav;
  const stop = portals.find((portal) => portal.kind === 'elevator')!.point;
  const height = (from: string, to: string) => {
    const altitude = new Map(model().levels.map((l) => [l.id, l.baseAltitude]));
    return Math.abs(altitude.get(to)! - altitude.get(from)!);
  };

  it('finds the floor by the height of the ride', () => {
    for (const [from, to, direction] of [
      ['L0', 'L1', 'up'],
      ['L0', 'L2', 'up'],
      ['L2', 'L1', 'down'],
      ['L2', 'L0', 'down'],
    ] as const) {
      const measured = height(from, to) * 1.15;
      expect(matchLift(nav, from, stop, direction, measured)).toMatchObject({
        toLevelId: to,
        exit: stop,
      });
    }
  });

  it('finds nothing without an elevator that goes that far, that way or near there', () => {
    expect(matchLift(nav, 'L0', stop, 'down', 4)).toBeNull();
    expect(matchLift(nav, 'L0', stop, 'up', 40)).toBeNull();
    expect(matchLift(nav, 'L0', [stop[0] + 200, stop[1]], 'up', height('L0', 'L1'))).toBeNull();
    expect(matchLift(nav, 'nope', stop, 'up', 4)).toBeNull();
    expect(matchLift(buildNavGrid(model()), 'L0', stop, 'up', 4)).toBeNull();
  });
});
