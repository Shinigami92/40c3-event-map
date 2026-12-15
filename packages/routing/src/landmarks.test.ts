import type { Point2D, Polygon } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { landmarkNear, landmarksVia, type Landmark, type LandmarkIndex } from './landmarks.ts';

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ],
];
const landmark = (name: string, rank: number, shape: Polygon | Point2D): Landmark => ({
  locationId: name,
  name,
  levelId: 'L0',
  rank,
  ...(typeof shape[0] === 'number'
    ? { point: shape as Point2D }
    : { point: [0, 0] as Point2D, polygon: shape as Polygon }),
});
const index = (...landmarks: Landmark[]): LandmarkIndex => ({
  byLevel: new Map([['L0', landmarks]]),
});
const path: Point2D[] = [
  [0, 0],
  [100, 0],
];
const names = (l: Landmark[]) => l.map((x) => x.name);

describe('landmarksVia', () => {
  it('names the most prominent places passed, in walking order', () => {
    const places = index(
      landmark('Late', 1, rect(80, -5, 85, 5)), // crossed
      landmark('Early', 2, rect(20, 1, 25, 6)), // 1 m beside the path
      landmark('Minor', 9, rect(50, -5, 55, 5)), // crossed, but less prominent
      landmark('Away', 0, rect(40, 10, 45, 20)), // 10 m off
      landmark('Kiosk', 0, [60, 4]), // label point only, within 5 m
    );
    expect(names(landmarksVia(places, 'L0', path, { maxVia: 3 }))).toEqual([
      'Early',
      'Kiosk',
      'Late',
    ]);
    expect(names(landmarksVia(places, 'L0', path))).toEqual(['Kiosk', 'Late']);
  });

  it('leaves out the places at the start and the end of the walk', () => {
    const places = index(
      landmark('Start', 0, rect(-5, -5, 5, 5)),
      landmark('End', 0, [99, 1]),
      landmark('Middle', 5, rect(45, -1, 55, 1)),
    );
    expect(names(landmarksVia(places, 'L0', path))).toEqual(['Middle']);
    expect(landmarksVia(places, 'other', path)).toEqual([]);
  });
});

describe('landmarkNear', () => {
  it('prefers the place containing the point, then the nearest one', () => {
    const places = index(
      landmark('Hall', 0, rect(0, 0, 50, 50)),
      landmark('Bar', 5, rect(10, 10, 20, 20)),
      landmark('Info', 3, [62, 10]),
    );
    expect(landmarkNear(places, 'L0', [15, 15])?.name).toBe('Hall');
    expect(landmarkNear(places, 'L0', [55, 10])?.name).toBe('Hall'); // 5 m away vs. Info 7 m
    expect(landmarkNear(places, 'L0', [60, 10])?.name).toBe('Info');
    expect(landmarkNear(places, 'L0', [80, 80])).toBeUndefined();
  });
});
