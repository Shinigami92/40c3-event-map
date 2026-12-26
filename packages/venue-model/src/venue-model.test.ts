import { describe, expect, it } from 'vitest';
import { venueToWorld, worldToVenue } from './coordinates.ts';
import type { VenueModel } from './schema.ts';
import { validateVenueModel } from './validate.ts';

const minimalModel = (): VenueModel => ({
  schemaVersion: 1,
  id: 'test',
  name: 'Test venue',
  source: {
    kind: 'c3nav',
    instance: 'https://example.org',
    fetchedAt: '2026-12-15T12:00:00.000Z',
    license: null,
    notes: [],
  },
  levels: [
    {
      id: 'l0',
      shortLabel: '0',
      name: 'Ground',
      baseAltitude: 0,
      defaultHeight: 3,
      kind: 'floor',
      order: 0,
    },
  ],
  floors: [
    {
      id: 'f0',
      levelId: 'l0',
      polygon: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ],
      synthetic: true,
    },
  ],
  spaces: [{ id: 's1', levelId: 'l0', outside: false, name: 'Hall' }],
  areas: [],
  obstacles: [],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [],
  pois: [{ id: 'p1', levelId: 'l0', spaceId: 's1', groups: [], position: [1, 1] }],
  elevators: [],
  labels: [],
  aliases: { 'hub-uuid': 'p1' },
});

describe('validateVenueModel', () => {
  it('accepts a consistent model', () => {
    expect(validateVenueModel(minimalModel()).errors).toEqual([]);
  });

  it('accepts an OSM model with and without overlays', () => {
    const source = {
      kind: 'osm' as const,
      fetchedAt: '2026-12-26T12:00:00.000Z',
      license: 'ODbL-1.0' as const,
      attribution: '© OpenStreetMap contributors',
      origin: { lat: 53.5, lon: 10 },
      notes: [],
    };
    const overlay = {
      kind: 'c3nav' as const,
      instance: 'https://example.org',
      fetchedAt: '2026-12-26T12:00:00.000Z',
      attribution: 'Map content: c3nav',
      permission: 'With permission.',
    };
    const parse = (value: VenueModel['source']) =>
      validateVenueModel({ ...minimalModel(), source: value }).model.source;
    expect(parse(source)).toEqual(source);
    expect(parse({ ...source, overlays: [overlay] })).toEqual({ ...source, overlays: [overlay] });
    expect(() => parse({ ...source, overlays: [{ ...overlay, permission: '' }] })).toThrow();
  });

  it('reports references to unknown levels, spaces and alias targets', () => {
    const model = minimalModel();
    model.pois[0] = { ...model.pois[0]!, levelId: 'nope', spaceId: 'missing' };
    model.aliases['broken'] = 'unknown-location';
    expect(validateVenueModel(model).errors).toEqual([
      'pois p1: unknown level nope',
      'p1: unknown space missing',
      'alias broken: unknown location unknown-location',
    ]);
  });

  it('reports duplicate feature ids across feature groups', () => {
    const model = minimalModel();
    model.columns.push({
      id: 'f0',
      levelId: 'l0',
      polygon: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      ],
    });
    expect(validateVenueModel(model).errors).toEqual(['columns f0: duplicate id']);
  });

  it('rejects structurally invalid input', () => {
    expect(() => validateVenueModel({ ...minimalModel(), schemaVersion: 2 })).toThrow();
  });
});

describe('venueToWorld', () => {
  it('maps east to +x, north to -z and altitude to +y', () => {
    const world = venueToWorld([3, 4], 13.2, 10);
    expect(world.x).toBe(3);
    expect(world.y).toBeCloseTo(3.2);
    expect(world.z).toBe(-4);
  });

  it('round-trips through worldToVenue', () => {
    const world = venueToWorld([12.5, -7], 22.9, 10);
    const back = worldToVenue(world, 10);
    expect(back.point[0]).toBeCloseTo(12.5);
    expect(back.point[1]).toBeCloseTo(-7);
    expect(back.altitude).toBeCloseTo(22.9);
  });
});
