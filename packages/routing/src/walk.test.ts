import type { Polygon, VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { buildNavGrid } from './nav-grid.ts';
import { constrainStep, PASS, StepWalker } from './walk.ts';

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ],
];

/** A 40 × 20 m floor with a wall at x = 19–21 (y < 15), and a table and a column at x = 10. */
const nav = buildNavGrid({
  levels: [
    {
      id: 'L0',
      shortLabel: '0',
      name: '0',
      baseAltitude: 0,
      defaultHeight: 4,
      kind: 'floor',
      order: 0,
    },
  ],
  floors: [{ id: 'f', levelId: 'L0', polygon: rect(0, 0, 40, 20), synthetic: true }],
  spaces: [],
  areas: [],
  obstacles: [
    { id: 'w', levelId: 'L0', polygon: rect(19, 0, 21, 15), altitude: 0, height: 3 },
    { id: 't', levelId: 'L0', polygon: rect(9, 2, 11, 6), altitude: 0, height: 0.8 },
  ],
  lineObstacles: [],
  columns: [{ id: 'c', levelId: 'L0', polygon: rect(9, 10, 11, 12) }],
  holes: [],
  ramps: [],
  stairs: [],
  pois: [],
  elevators: [],
  labels: [],
} as unknown as VenueModel);

describe('constrainStep', () => {
  it('takes free steps as they are', () => {
    expect(constrainStep(nav, 'L0', [5, 5], [5.7, 5])).toEqual([5.7, 5]);
  });

  it('slides along a wall instead of walking through it', () => {
    const [x, y] = constrainStep(nav, 'L0', [18.5, 5], [19.5, 5.7]);
    expect(x).toBe(18.5);
    expect(y).toBeCloseTo(5.7);
  });

  it('stays put when the step leads straight into a wall or off the floor', () => {
    expect(constrainStep(nav, 'L0', [18.5, 5], [19.5, 5])).toEqual([18.5, 5]);
    expect(constrainStep(nav, 'L0', [0.5, 5], [-0.5, 5])).toEqual([0.5, 5]);
  });

  it('lets the user walk off an obstacle they were placed on, and ignores unknown levels', () => {
    expect(constrainStep(nav, 'L0', [20, 5], [21.6, 5])).toEqual([21.6, 5]);
    expect(constrainStep(nav, 'nope', [0, 0], [1, 1])).toEqual([1, 1]);
  });
});

describe('tables and columns', () => {
  it('stop routes, not steps', () => {
    const grid = nav.levels[0]!;
    const cell = (x: number, y: number) =>
      Math.floor((y - grid.originY) / 0.5) * grid.width + Math.floor((x - grid.originX) / 0.5);
    expect([grid.walkable[cell(10, 4)], grid.passable[cell(10, 4)]]).toEqual([0, 1]);
    expect([grid.walkable[cell(10, 11)], grid.passable[cell(10, 11)]]).toEqual([0, 1]);
    expect(constrainStep(nav, 'L0', [8.7, 4], [9.4, 4])).toEqual([9.4, 4]);
  });
});

describe('StepWalker', () => {
  const walk = (from: [number, number], delta: [number, number], steps: number) => {
    const walker = new StepWalker();
    let at = from;
    for (let i = 0; i < steps; i++) at = walker.step(nav, 'L0', at, delta) as [number, number];
    return at;
  };

  it('goes on behind what the user evidently walked past', () => {
    const steps = Math.ceil((PASS.after + 1) / 0.7);
    expect(walk([18.5, 5], [0.7, 0], 1)).toEqual([18.5, 5]);
    expect(walk([18.5, 5], [0.7, 0], steps)[0]).toBeGreaterThan(21);
  });

  it('never leaves the floor', () => {
    const [x] = walk([0.6, 5], [-0.7, 0], 40);
    expect(x).toBeGreaterThan(0);
  });

  it('slides along a wall for as long as the user walks along it', () => {
    const [x, y] = walk([18.5, 2], [0.3, 0.65], 15);
    expect(x).toBeLessThan(19);
    expect(y).toBeGreaterThan(10);
  });

  it('starts over when the position was set elsewhere in between', () => {
    const walker = new StepWalker();
    walker.step(nav, 'L0', [18.5, 5], [0.7, 0]);
    walker.step(nav, 'L0', [18.5, 5], [0.7, 0]);
    expect(walker.step(nav, 'L0', [18.4, 9], [0.7, 0])).toEqual([18.4, 9]);
  });
});
