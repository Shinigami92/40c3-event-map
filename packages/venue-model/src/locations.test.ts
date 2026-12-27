import { describe, expect, it } from 'vitest';
import {
  anchorRadius,
  buildLocationIndex,
  distanceToPolygon,
  nearbyLocations,
  pointInPolygon,
  ringCentroid,
  searchLocations,
} from './locations.ts';
import type { VenueModel } from './schema.ts';

const model: VenueModel = {
  schemaVersion: 1,
  id: 'v',
  name: 'Venue',
  source: { kind: 'c3nav', instance: 'x', fetchedAt: 'x', license: null, notes: [] },
  levels: [
    {
      id: 'L0',
      shortLabel: '0',
      name: 'Ground',
      baseAltitude: 0,
      defaultHeight: 3,
      kind: 'floor',
      order: 0,
    },
  ],
  floors: [],
  spaces: [
    { id: 's1', levelId: 'L0', outside: false, slug: 'hall-f', name: 'Hall Fuse' },
    { id: 's2', levelId: 'L0', outside: false, name: 'Empty' },
  ],
  areas: [
    {
      id: 'a1',
      levelId: 'L0',
      spaceId: 's1',
      groups: ['Assembly'],
      polygon: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ],
    },
  ],
  obstacles: [],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [],
  pois: [{ id: 'p1', levelId: 'L0', spaceId: 's1', groups: [], position: [30, 10] }],
  elevators: [],
  labels: [],
  aliases: { 'hub-uuid': 'p1' },
};

describe('nearbyLocations', () => {
  const square = (x: number, y: number, size: number): [number, number][][] => [
    [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
    ],
  ];
  const venue: VenueModel = {
    ...model,
    spaces: [
      { id: 'hall', levelId: 'L0', outside: false, name: 'Hall', polygon: square(0, 0, 100) },
      { id: 'up', levelId: 'L1', outside: false, name: 'Upstairs', polygon: square(0, 0, 100) },
      { id: 'nowhere', levelId: 'L0', outside: false, name: 'Nowhere' },
    ],
    areas: [
      { id: 'near', levelId: 'L0', groups: [], name: 'Near', polygon: square(10, 10, 5) },
      { id: 'far', levelId: 'L0', groups: [], name: 'Far', polygon: square(60, 60, 5) },
      { id: 'nameless', levelId: 'L0', groups: [], polygon: square(12, 12, 1) },
    ],
    pois: [
      { id: 'desk', levelId: 'L0', groups: ['Desk'], position: [20, 12] },
      { id: 'desk-2', levelId: 'L0', groups: ['Desk'], position: [40, 12] },
    ],
  };
  const near = (limit?: number) =>
    nearbyLocations(
      venue,
      buildLocationIndex(venue),
      (levelId) => levelId === 'L0',
      [12, 12],
      limit,
    ).map((l) => l.locationId);

  it('lists named places on the floor, nearest first and the smaller of two around the point', () => {
    expect(near()).toEqual(['near', 'hall', 'desk', 'far']);
  });

  it('keeps to the limit', () => {
    expect(near(2)).toEqual(['near', 'hall']);
  });
});

describe('anchorRadius', () => {
  const index = buildLocationIndex(model);

  it('is the distance to the farthest corner', () => {
    expect(anchorRadius(index.anchor('a1')!)).toBeCloseTo(Math.hypot(5, 5));
  });

  it('is unknown without an outline', () => {
    expect(anchorRadius(index.anchor('p1')!)).toBeUndefined();
  });
});

describe('buildLocationIndex', () => {
  const index = buildLocationIndex(model);

  it('resolves IDs, slugs and aliases', () => {
    expect(index.resolve('a1')).toBe('a1');
    expect(index.resolve('hall-f')).toBe('s1');
    expect(index.resolve('hub-uuid')).toBe('p1');
    expect(index.resolve('unknown')).toBeUndefined();
  });

  it('anchors areas at their centroid and POIs at their position', () => {
    expect(index.anchor('a1')).toMatchObject({ levelId: 'L0', point: [5, 5] });
    expect(index.anchor('p1')).toMatchObject({ point: [30, 10] });
  });

  it('anchors spaces without geometry at the centre of their contents', () => {
    expect(index.anchor('s1')).toEqual({ locationId: 's1', levelId: 'L0', point: [15, 5] });
    expect(index.anchor('s2')).toBeUndefined();
  });

  it('anchors spaces without geometry at their representative point, if there is one', () => {
    const spaces = model.spaces.map((space) => ({ ...space, point: [3, 4] as [number, number] }));
    const withPoints = buildLocationIndex({ ...model, spaces });
    expect(withPoints.anchor('s1')).toEqual({ locationId: 's1', levelId: 'L0', point: [3, 4] });
    expect(withPoints.anchor('s2')).toMatchObject({ point: [3, 4] });
  });

  it('names locations by name, then group, then slug, then ID', () => {
    expect(index.displayName('s1')).toBe('Hall Fuse');
    expect(index.displayName('a1')).toBe('Assembly');
  });
});

describe('ringCentroid', () => {
  it('weights by area, not by vertex count', () => {
    const [x, y] = ringCentroid([
      [0, 0],
      [4, 0],
      [4, 0.0001],
      [4, 2],
      [0, 2],
    ]);
    expect(x).toBeCloseTo(2);
    expect(y).toBeCloseTo(1);
  });
});

describe('areaAt', () => {
  const index = buildLocationIndex(model);

  it('finds the area containing a point on the same level only', () => {
    expect(index.areaAt('L0', [5, 5])).toBe('a1');
    expect(index.areaAt('other', [5, 5])).toBeUndefined();
  });

  it('falls back to the nearest area within a distance', () => {
    expect(index.areaAt('L0', [13, 5])).toBeUndefined();
    expect(index.areaAt('L0', [13, 5], { maxDistance: 5 })).toBe('a1');
    expect(index.areaAt('L0', [30, 5], { maxDistance: 5 })).toBeUndefined();
  });

  it('can skip unnamed areas', () => {
    expect(index.areaAt('L0', [5, 5], { namedOnly: true })).toBeUndefined();
  });
});

describe('polygon helpers', () => {
  const square: [number, number][][] = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
    [
      [4, 4],
      [6, 4],
      [6, 6],
      [4, 6],
    ],
  ];

  it('treats holes as outside', () => {
    expect(pointInPolygon([2, 2], square)).toBe(true);
    expect(pointInPolygon([5, 5], square)).toBe(false);
    expect(pointInPolygon([12, 5], square)).toBe(false);
  });

  it('measures the distance to the outline', () => {
    expect(distanceToPolygon([2, 2], square)).toBe(0);
    expect(distanceToPolygon([13, 14], square)).toBeCloseTo(5);
  });
});

describe('searchLocations', () => {
  const square = (x: number): VenueModel['areas'][number]['polygon'] => [
    [
      [x, 0],
      [x + 1, 0],
      [x + 1, 1],
      [x, 1],
    ],
  ];
  const venue: VenueModel = {
    ...model,
    spaces: [
      { id: 's-hall1', levelId: 'L0', outside: false, name: 'Hall 1' },
      { id: 's-foyer', levelId: 'L0', outside: false, name: 'Hall 1 Foyer' },
      { id: 's-hall10', levelId: 'L0', outside: false, name: 'Hall 10' },
      { id: 's-none', levelId: 'L0', outside: false },
    ],
    areas: [
      {
        id: 'a-stage',
        levelId: 'L0',
        groups: ['Lecture Hall'],
        name: 'Stage Hall 1',
        polygon: square(0),
      },
      { id: 'a-hall1', levelId: 'L0', groups: [], name: 'Hall 1', polygon: square(2) },
      { id: 'a-toilet', levelId: 'L0', groups: ['Toilets'], polygon: square(4) },
      { id: 'a-toilet2', levelId: 'L0', groups: ['Toilets'], polygon: square(6) },
      {
        id: 'a-bar',
        levelId: 'L0',
        groups: ['Bar'],
        name: 'Rubiks',
        slug: 'cube-bar',
        polygon: square(8),
      },
    ],
    pois: [{ id: 'p-chall', levelId: 'L0', groups: [], name: 'Marshall Desk', position: [0, 0] }],
  };
  const ids = (query: string, limit?: number) =>
    searchLocations(venue, query, limit).map((match) => match.locationId);

  it('returns nothing for an empty query', () => {
    expect(ids('  ')).toEqual([]);
  });

  it('ranks names that start with the query first, shorter names before longer ones', () => {
    expect(ids('hall 1')).toEqual(['s-hall1', 's-foyer', 's-hall10', 'a-stage']);
  });

  it('ranks a word start before a match inside a word', () => {
    expect(ids('hall')).toEqual(['s-hall1', 's-hall10', 's-foyer', 'a-stage', 'p-chall']);
  });

  it('keeps one of several locations with the same name on a level', () => {
    expect(ids('toilets')).toEqual(['a-toilet']);
    expect(searchLocations(venue, 'toilets')[0]).toStrictEqual({
      locationId: 'a-toilet',
      kind: 'area',
      name: 'Toilets',
      group: undefined,
      levelId: 'L0',
    });
  });

  it('finds locations by group or slug, after matches by name', () => {
    expect(ids('bar')).toEqual(['a-bar']);
    expect(ids('cube')).toEqual(['a-bar']);
    expect(ids('lecture')).toEqual(['a-stage']);
    expect(searchLocations(venue, 'lecture')[0]?.group).toBe('Lecture Hall');
  });

  it('needs every word and honours the limit', () => {
    expect(ids('hall foyer')).toEqual(['s-foyer']);
    expect(ids('hall kitchen')).toEqual([]);
    expect(ids('hall', 2)).toEqual(['s-hall1', 's-hall10']);
  });
});
