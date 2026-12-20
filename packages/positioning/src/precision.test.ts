import type { VenueArea, VenueSpace } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import type { Position } from './position.ts';
import { GRID_M, createApproximator } from './precision.ts';

const square = (x: number, y: number, size: number): [number, number][][] => [
  [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ],
];
const space = (id: string, polygon: [number, number][][]): VenueSpace => ({
  id,
  levelId: 'L0',
  outside: false,
  polygon,
});
const area = (id: string, polygon: [number, number][][]): VenueArea => ({
  id,
  levelId: 'L0',
  groups: [],
  polygon,
});

const at = (x: number, y: number, levelId = 'L0'): Position => ({
  levelId,
  point: [x, y],
  accuracyMeters: 3,
  timestamp: 1,
  source: 'manual',
});

describe('approximate positions', () => {
  const approximate = createApproximator({
    // A hall 100 × 100 m with a 20 × 20 m stage and a 5 × 5 m booth in it.
    spaces: [space('hall', square(0, 0, 100))],
    areas: [area('stage', square(10, 10, 20)), area('booth', square(60, 60, 5))],
  });

  it('snaps to the smallest region that is not too small', () => {
    expect(approximate(at(12, 27))).toMatchObject({
      levelId: 'L0',
      point: [20, 20],
      approximate: true,
    });
    // The booth is too small to stand for a place: the hall's centre instead.
    const inBooth = approximate(at(62, 63));
    expect(inBooth.point).toEqual([50, 50]);
    expect(inBooth.accuracyMeters).toBeCloseTo(Math.sqrt(10_000 / Math.PI));
  });

  it('gives the same answer anywhere in a region, so jitter reveals nothing', () => {
    expect(approximate(at(11, 11)).point).toEqual(approximate(at(29, 29)).point);
  });

  it("never passes on the sensor's accuracy, however it changes (C8)", () => {
    const answers = [3, 25, 40, 250].flatMap((accuracyMeters) =>
      [at(11, 11), at(29, 29), at(130, -12)].map((position) =>
        approximate({ ...position, accuracyMeters }),
      ),
    );
    const stage = Math.sqrt(400 / Math.PI);
    const cell = (GRID_M * Math.SQRT2) / 2;
    expect(answers.map((a) => a.accuracyMeters)).toEqual(
      [3, 25, 40, 250].flatMap(() => [stage, stage, cell]),
    );
  });

  it('uses a coarse grid outside any region, on the same floor', () => {
    const outside = approximate(at(130, -12, 'L0'));
    expect(outside.point).toEqual([137.5, -12.5]);
    expect(outside.accuracyMeters).toBeGreaterThanOrEqual(GRID_M / 2);
    expect(approximate(at(12, 27, 'L1')).point).toEqual([GRID_M / 2, GRID_M + GRID_M / 2]);
  });
});
