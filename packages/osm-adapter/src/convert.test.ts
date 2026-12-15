import { readFileSync } from 'node:fs';
import { validateVenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { convertOsmVenue, ringCentroid } from './convert.ts';
import { venueFactsSchema, type VenueFacts } from './facts.ts';
import type { OsmBundle } from './osm.ts';
import { localProjection } from './project.ts';

const origin = { lat: 53.561, lon: 9.977 };

const facts = (): VenueFacts => ({
  description: 'test',
  name: 'Test venue',
  origin,
  levels: [
    { id: 'eg', shortLabel: '0', name: 'Ground floor', baseAltitude: 0, defaultHeight: 5 },
    { id: 'og', shortLabel: '1', name: 'Upper floor', baseAltitude: 7, defaultHeight: 5 },
  ],
  halls: [
    { id: 'hall-a', name: 'Hall A', osmWay: 1, levels: ['eg'] },
    { id: 'hall-b', name: 'Hall B', osmWay: 2, levels: ['eg', 'og'] },
  ],
  connectors: [{ id: 'connector-a-b', osmWay: 3, levels: ['eg'] }],
  entrances: [{ id: 'entrance-main', name: 'Main entrance', osmNode: 100 }],
  missing: ['No walls.'],
});

/** Squares of 0.001° (about 66 × 111 m) side by side, east of the origin. */
function bundle(): OsmBundle {
  const nodes: OsmBundle['nodes'] = [];
  const ways: OsmBundle['ways'] = [];
  let next = 1000;
  const square = (wayId: number, lon: number, lat: number) => {
    const ids = [
      [lat, lon],
      [lat, lon + 0.001],
      [lat + 0.001, lon + 0.001],
      [lat + 0.001, lon],
    ].map(([la, lo]) => {
      const id = next++;
      nodes.push({ type: 'node', id, lat: la!, lon: lo! });
      return id;
    });
    ways.push({ type: 'way', id: wayId, nodes: [...ids, ids[0]!] });
  };
  square(1, origin.lon, origin.lat);
  square(2, origin.lon + 0.002, origin.lat);
  square(3, origin.lon + 0.001, origin.lat);
  nodes.push({ type: 'node', id: 100, lat: origin.lat, lon: origin.lon + 0.0005 });
  return { fetchedAt: '2026-12-15T12:00:00.000Z', nodes, ways };
}

describe('OSM outline venue', () => {
  it('projects to metres east and north of the origin', () => {
    const { toLocal, toWgs84 } = localProjection(origin);
    expect(toLocal(origin.lat, origin.lon)).toEqual([0, 0]);
    const [x, y] = toLocal(origin.lat + 0.001, origin.lon + 0.001);
    expect(x).toBeCloseTo(66.3, 0);
    expect(y).toBeCloseTo(111.3, 0);
    const back = toWgs84([x, y]);
    expect(back.lat).toBeCloseTo(origin.lat + 0.001, 6);
    expect(back.lon).toBeCloseTo(origin.lon + 0.001, 6);
  });

  it('builds a hall space per level, connector floors and entrances', () => {
    const { model, warnings } = convertOsmVenue(facts(), bundle(), { venueId: 'test' });
    expect(warnings).toEqual([]);
    expect(validateVenueModel(model).errors).toEqual([]);
    expect(model.source).toMatchObject({ kind: 'osm', license: 'ODbL-1.0', origin });
    expect(model.levels.map((l) => [l.id, l.order])).toEqual([
      ['eg', 0],
      ['og', 1],
    ]);
    expect(model.spaces.map((s) => [s.slug, s.levelId, s.name])).toEqual([
      ['hall-a', 'eg', 'Hall A'],
      ['hall-b', 'eg', 'Hall B (ground floor)'],
      ['hall-b-og', 'og', 'Hall B (upper floor)'],
    ]);
    expect(model.floors).toHaveLength(4);
    expect(model.floors.every((f) => f.synthetic)).toBe(true);
    expect(model.labels.map((l) => l.text)).toEqual(['Hall A', 'Hall B', 'Hall B']);
    // The label sits in the middle of the hall.
    expect(model.labels[0]!.point[0]).toBeCloseTo(33.2, 0);
    expect(model.labels[0]!.point[1]).toBeCloseTo(55.7, 0);
    expect(model.pois).toEqual([
      expect.objectContaining({ slug: 'entrance-main', groups: ['Entrance'], levelId: 'eg' }),
    ]);
    expect(model.source.notes).toContain('No walls.');
  });

  it('warns about missing or open outlines and unknown levels instead of guessing', () => {
    const data = bundle();
    data.ways = data.ways.filter((way) => way.id !== 2);
    data.ways[0]!.nodes.pop();
    const broken = facts();
    broken.connectors[0]!.levels = ['eg', 'roof'];
    broken.entrances[0]!.osmNode = 999;
    const { model, warnings } = convertOsmVenue(broken, data, { venueId: 'test' });
    expect(warnings).toEqual([
      'Hall A: OSM way 1 is not a closed outline',
      'Hall B: OSM way 2 is missing',
      'connector-a-b: unknown level roof',
      'Main entrance: OSM node 999 is missing',
    ]);
    expect(model.spaces).toEqual([]);
    expect(model.floors).toHaveLength(1);
  });

  it('computes centroids of rings', () => {
    const ring: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 4],
      [0, 4],
      [0, 0],
    ];
    expect(ringCentroid(ring)).toEqual([5, 2]);
  });

  it('accepts the committed 40C3 facts', () => {
    const file = new URL('../../../events/40c3/venue-facts.json', import.meta.url);
    const parsed = venueFactsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    const levels = new Set(parsed.levels.map((l) => l.id));
    for (const item of [...parsed.halls, ...parsed.connectors]) {
      expect(
        item.levels.every((l) => levels.has(l)),
        item.id,
      ).toBe(true);
    }
  });
});
