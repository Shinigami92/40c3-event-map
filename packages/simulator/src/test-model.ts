import type { Polygon, VenueModel } from '@event-map/venue-model';

/* A small synthetic venue for tests. */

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
const area = (id: string, levelId: string, name: string, polygon: Polygon) => ({
  id,
  levelId,
  name,
  groups: [],
  polygon,
});

/**
 * Two 120 × 60 m floors with a staircase at (60, 55), an elevator at (115, 55) and named
 * areas on both.
 */
export const testModel: VenueModel = {
  schemaVersion: 1,
  id: 'test',
  name: 'Test',
  source: { kind: 'c3nav', instance: 'x', fetchedAt: 'x', license: null, notes: [] },
  levels: [
    level('L0', 0),
    level('L01', 1, { kind: 'intermediate', onTopOf: 'L0' }),
    level('L1', 5),
  ],
  floors: [
    { id: 'f0', levelId: 'L0', polygon: rect(0, 0, 120, 60), synthetic: true },
    { id: 'f1', levelId: 'L1', polygon: rect(0, 0, 120, 60), synthetic: true },
  ],
  spaces: [],
  areas: [
    area('a1', 'L0', 'Stage', rect(5, 5, 25, 25)),
    area('a2', 'L0', 'Bar', rect(90, 5, 110, 25)),
    area('a3', 'L1', 'Workshop', rect(5, 30, 25, 50)),
    area('a4', 'L1', 'Lounge', rect(90, 30, 110, 50)),
  ],
  obstacles: [],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [
    {
      id: 's1',
      levelId: 'L01',
      line: [
        [58, 54],
        [62, 54],
      ],
    },
    {
      id: 's2',
      levelId: 'L01',
      line: [
        [58, 56],
        [62, 56],
      ],
    },
  ],
  pois: [],
  elevators: [
    {
      id: 'e1',
      name: 'Lift',
      confirmed: false,
      stops: [
        { levelId: 'L0', point: [115, 55] },
        { levelId: 'L1', point: [115, 55] },
      ],
    },
  ],
  labels: [],
  aliases: {},
};
