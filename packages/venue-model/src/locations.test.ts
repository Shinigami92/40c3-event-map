import { describe, expect, it } from 'vitest';
import { buildLocationIndex, ringCentroid } from './locations.ts';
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
      groups: [],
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
  aliases: { 'hub-uuid': 'p1' },
};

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

  it('names locations by name, then slug, then ID', () => {
    expect(index.displayName('s1')).toBe('Hall Fuse');
    expect(index.displayName('a1')).toBe('a1');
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
