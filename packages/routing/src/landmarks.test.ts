import type { Point2D, Polygon, VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import {
  buildLandmarks,
  landmarkNear,
  landmarksVia,
  type Landmark,
  type LandmarkIndex,
} from './landmarks.ts';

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

describe('buildLandmarks', () => {
  it('does not name a hall without outline when the walk starts or ends inside it', () => {
    const level = { shortLabel: '0', name: '0', baseAltitude: 0, defaultHeight: 4, order: 0 };
    const area = (id: string, polygon: Polygon) => ({
      id,
      levelId: 'L0',
      spaceId: 'hall',
      groups: [],
      polygon,
    });
    const model = {
      levels: [{ id: 'L0', kind: 'floor', ...level }],
      spaces: [{ id: 'hall', levelId: 'L0', name: 'Hall', outside: false }],
      // The hall's public parts: two stands in opposite corners.
      areas: [area('stand-a', rect(0, 0, 10, 10)), area('stand-b', rect(90, 30, 100, 40))],
      labels: [
        { locationId: 'hall', levelId: 'L0', point: [50, 20], text: 'Hall' },
        { locationId: 'stand-a', levelId: 'L0', point: [5, 5], text: 'Stand A' },
      ].map((l) => ({ ...l, minZoom: 0, maxZoom: 10, fontSize: 16 })),
    } as unknown as VenueModel;
    const places = buildLandmarks(model);
    const through: Point2D[] = [
      [50, 60],
      [50, 20],
      [50, -20],
    ];
    const fromInside: Point2D[] = [
      [60, 25],
      [50, 20],
      [50, -20],
    ];
    expect(names(landmarksVia(places, 'L0', through))).toEqual(['Hall']);
    expect(names(landmarksVia(places, 'L0', fromInside))).toEqual([]);
    expect(names(landmarksVia(places, 'L0', [...fromInside].reverse()))).toEqual([]);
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
