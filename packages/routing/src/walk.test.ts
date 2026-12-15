import type { Polygon, VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { buildNavGrid } from './nav-grid.ts';
import { constrainStep } from './walk.ts';

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ],
];

/** A 40 × 20 m floor with a wall at x = 19–21 (y < 15). */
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
  obstacles: [{ id: 'w', levelId: 'L0', polygon: rect(19, 0, 21, 15), altitude: 0, height: 3 }],
  lineObstacles: [],
  columns: [],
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
