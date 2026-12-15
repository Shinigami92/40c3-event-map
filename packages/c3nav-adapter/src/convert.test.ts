import { validateVenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { convertC3navBundle, isPlaceholderTitle } from './convert.ts';
import type { RawBundle } from './raw-schemas.ts';
import { clusterPoints, ringArea, samplePolyline, synthesizeFloors } from './synthetic-floors.ts';

const square = (x: number, y: number, size: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
      [x, y],
    ],
  ],
});

const bundle = (): RawBundle => ({
  levels: [
    {
      id: 1,
      short_label: '0',
      title: 'Level 0',
      base_altitude: 10,
      default_height: 3,
      on_top_of: null,
    },
    {
      id: 2,
      short_label: '0-1',
      title: 'Level 0 → 1',
      base_altitude: 11,
      default_height: 3,
      on_top_of: 1,
    },
  ],
  spaces: [
    { id: 10, level: 1, outside: false, geometry: null, title: 'Hall', slug: 'hall' },
    { id: 11, level: 1, outside: true, geometry: null, title: 'Plaza', slug: 'plaza' },
  ],
  areas: [
    { id: 20, space: 10, groups: [5], geometry: square(0, 0, 20), title: 'Assembly', slug: 'asm' },
  ],
  pois: [
    {
      id: 21,
      space: 10,
      groups: [],
      geometry: { type: 'Point', coordinates: [5, 5] },
      title: 'Bar',
    },
  ],
  obstacles: [
    { id: 30, space: 10, altitude: 0, height: 1, geometry: square(2, 2, 1) },
    // Far away and outdoors: must not influence the synthetic floor.
    { id: 31, space: 11, altitude: 0, height: 1, geometry: square(500, 500, 2) },
  ],
  lineobstacles: [],
  columns: [],
  holes: [{ space: 10, geometry: square(10, 10, 2) }],
  ramps: [],
  stairs: [
    {
      id: 40,
      space: 10,
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0, 1],
        ],
      },
    },
  ],
  locationgroups: [{ id: 5, title: 'Assembly', category: 1 }],
  locationredirects: [
    { slug: '0b7ab120-e62b-4315-a23c-90b70fd93696', target: 20 },
    { slug: 'gone', target: 999 },
  ],
});

const meta = { instance: 'https://39c3.c3nav.de', fetchedAt: '2026-12-15T12:00:00.000Z' };

describe('convertC3navBundle', () => {
  const { model, warnings } = convertC3navBundle(bundle(), meta, {
    venueId: 'v',
    venueName: 'Venue',
  });

  it('produces a model that passes validation', () => {
    expect(validateVenueModel(model).errors).toEqual([]);
  });

  it('orders levels by altitude and marks intermediate levels', () => {
    expect(model.levels.map((l) => [l.id, l.kind, l.onTopOf])).toEqual([
      ['c3nav:level:1', 'floor', undefined],
      ['c3nav:level:2', 'intermediate', 'c3nav:level:1'],
    ]);
  });

  it('strips the repeated closing point from GeoJSON rings', () => {
    expect(model.areas[0]!.polygon[0]).toHaveLength(4);
  });

  it('resolves group titles and keeps holes without source IDs', () => {
    expect(model.areas[0]!.groups).toEqual(['Assembly']);
    expect(model.holes.map((h) => h.id)).toEqual(['c3nav:hole:i0']);
  });

  it('keeps aliases only for known locations and reports the rest', () => {
    expect(model.aliases).toEqual({ '0b7ab120-e62b-4315-a23c-90b70fd93696': 'c3nav:20' });
    expect(warnings).toContain('skipped 1× redirect to a location that is not part of the model');
  });

  it('synthesizes indoor floors only, flagged as synthetic', () => {
    const floors = model.floors.filter((f) => f.levelId === 'c3nav:level:1');
    expect(floors).toHaveLength(1);
    expect(floors[0]!.synthetic).toBe(true);
    const xs = floors[0]!.polygon[0]!.map((p) => p[0]);
    expect(Math.max(...xs)).toBeLessThan(100); // the outdoor obstacle at x=500 is excluded
    expect(model.source.notes.join(' ')).toContain('synthetic');
  });
});

describe('synthetic floor helpers', () => {
  it('samples long edges', () => {
    expect(
      samplePolyline(
        [
          [0, 0],
          [10, 0],
        ],
        2,
      ),
    ).toHaveLength(6);
  });

  it('computes ring areas', () => {
    expect(
      ringArea([
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
      ]),
    ).toBe(12);
  });

  it('separates distant clusters and merges adjacent ones', () => {
    const clusters = clusterPoints(
      [
        [0, 0],
        [5, 5],
        [11, 11],
        [100, 100],
      ],
      6,
    );
    expect(clusters.map((c) => c.length).sort()).toEqual([1, 3]);
  });

  it('drops clusters below the minimum area', () => {
    const tiny = synthesizeFloors([
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ]);
    expect(tiny).toEqual([]);
  });
});

describe('isPlaceholderTitle', () => {
  it('recognizes c3nav automatic titles only', () => {
    expect(isPlaceholderTitle('Area 3450')).toBe(true);
    expect(isPlaceholderTitle('Area 51 Assembly')).toBe(false);
    expect(isPlaceholderTitle('SoS Stage H')).toBe(false);
    expect(isPlaceholderTitle(null)).toBe(false);
  });
});
