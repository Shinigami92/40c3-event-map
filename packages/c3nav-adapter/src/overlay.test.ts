import { readFileSync } from 'node:fs';
import {
  buildLocationIndex,
  localProjection,
  pointInPolygon,
  type Point2D,
  validateVenueModel,
  type VenueModel,
} from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import {
  type C3navOverlay,
  c3navOverlaySchema,
  clipToConvex,
  overlayC3nav,
  rampLine,
} from './overlay.ts';
import { c3navToWgs84, utmToWgs84 } from './projection.ts';
import type { RawBundle, RawProjection } from './raw-schemas.ts';
import { ringArea } from './synthetic-floors.ts';

/** As `https://40c3.c3nav.de/api/v2/map/projection/` gave it on 2026-12-26. */
const projection: RawProjection = {
  proj4: '+proj=utm +zone=33 +ellps=GRS80 +units=m +no_defs',
  zero_point: [166910, 5946510],
  rotation_matrix: [
    ...[0.7553961896900085, -0.6552683393860996, 0, 0],
    ...[0.6552683393860996, 0.7553961896900085, 0, 0],
    ...[0, 0, 1, 0],
    ...[0, 0, 0, 1],
  ],
};
const origin = { lat: 53.561, lon: 9.977 };
/** Where the origin lies on c3nav's map (computed independently with the forward series). */
const ORIGIN_ON_MAP: Point2D = [440.308, 264.403];

const rect = (x: number, y: number, w: number, h: number): Point2D[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const [ox, oy] = ORIGIN_ON_MAP.map(Math.round) as Point2D;
const polygon = (x: number, y: number, w: number, h: number) => {
  const ring = rect(ox + x, oy + y, w, h);
  return { type: 'Polygon', coordinates: [[...ring, ring[0]!]] };
};
const line = (...points: Point2D[]) => ({
  type: 'LineString',
  coordinates: points.map(([x, y]) => [ox + x, oy + y]),
});
const at = (level: number, x: number, y: number) =>
  [level, ox + x, oy + y] as [number, number, number];
const bounds = (x: number, y: number, w: number, h: number) =>
  [
    [ox + x, oy + y],
    [ox + x + w, oy + y + h],
  ] as [Point2D, Point2D];

/** The model's frame is north-up, c3nav's is turned: a hall outline in the model's frame. */
const place = (point: Point2D): Point2D => {
  const { lat, lon } = c3navToWgs84(projection)(point);
  return localProjection(origin).toLocal(lat, lon);
};
const outline = rect(ox, oy, 60, 40).map(place);

const base = (): VenueModel => ({
  schemaVersion: 1,
  id: 'venue',
  name: 'Venue',
  source: {
    kind: 'osm',
    fetchedAt: '2026-12-26T12:00:00.000Z',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    origin,
    notes: [],
  },
  levels: [
    {
      id: 'eg',
      shortLabel: '0',
      name: 'Ground floor',
      baseAltitude: 0,
      defaultHeight: 5,
      kind: 'floor',
      order: 0,
    },
    {
      id: 'og',
      shortLabel: '1',
      name: 'Upper floor',
      baseAltitude: 7.5,
      defaultHeight: 5,
      kind: 'floor',
      order: 1,
    },
  ],
  floors: [
    { id: 'f0', levelId: 'eg', polygon: [outline], synthetic: true },
    { id: 'f1', levelId: 'og', polygon: [outline], synthetic: true },
  ],
  spaces: [
    { id: 'm:hall', levelId: 'eg', name: 'Hall', slug: 'hall', outside: false, polygon: [outline] },
    {
      id: 'm:hall-og',
      levelId: 'og',
      name: 'Hall up',
      slug: 'hall-og',
      outside: false,
      polygon: [outline],
    },
  ],
  areas: [],
  obstacles: [],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [],
  pois: [],
  elevators: [],
  labels: [
    {
      locationId: 'm:hall',
      levelId: 'eg',
      point: [0, 0],
      text: 'Hall',
      minZoom: -1,
      maxZoom: 6,
      fontSize: 18,
    },
    {
      locationId: 'm:hall-og',
      levelId: 'og',
      point: [0, 0],
      text: 'Hall',
      minZoom: -1,
      maxZoom: 6,
      fontSize: 18,
    },
  ],
  aliases: {},
});

const level = (id: number, label: string, altitude: number, onTopOf: number | null = null) => ({
  id,
  short_label: label,
  title: `Level ${label}`,
  base_altitude: altitude,
  default_height: 3,
  on_top_of: onTopOf,
});
const space = (id: number, on: number, title: string, slug: string, groups: number[] = []) => ({
  id,
  level: on,
  outside: false,
  geometry: null,
  title,
  effective_slug: slug,
  groups,
});

const bundle = (): RawBundle => ({
  levels: [
    level(5, '0-1', 3, 2),
    level(2, '0', 0),
    level(9, '2', 10),
    level(3, '1', 7),
    level(7, '1-2', 9, 3),
  ],
  spaces: [
    space(10, 2, 'c3nav hall', 'h0'),
    space(11, 3, 'c3nav hall up', 'h1'),
    space(12, 2, 'North restroom', 's:12', [1]),
    space(13, 9, 'Room Prag', 'prag'),
    space(14, 5, 'Space 14', 's:14'),
    space(15, 5, 'Hall fire escape 1', 's:15'),
    space(16, 7, 'Fire Escape 2', 's:16'),
    space(17, 2, 'Lift Level 0', 's:17'),
    space(18, 3, 'Lift Level 1', 's:18'),
  ],
  areas: [
    {
      id: 20,
      space: 10,
      groups: [2],
      geometry: polygon(5, 5, 4, 3),
      title: 'c-base',
      effective_slug: 'c-base',
    },
  ],
  pois: [
    {
      id: 21,
      space: 12,
      groups: [],
      geometry: { type: 'Point', coordinates: [ox + 3, oy + 3] },
      title: 'Dial-up',
    },
  ],
  obstacles: [],
  lineobstacles: [],
  columns: [],
  holes: [
    { space: 11, geometry: polygon(10, 10, 5, 5) },
    // Open air next to the upper floor.
    { space: 11, geometry: polygon(100, 10, 50, 50) },
  ],
  ramps: [{ id: 30, space: 14, geometry: polygon(20, 10, 16, 1.2) }],
  stairs: [
    { id: 40, space: 15, geometry: line([1, 1], [2, 1]) },
    { id: 41, space: 16, geometry: line([1, 1], [2, 1]) },
  ],
  locationgroups: [
    { id: 1, title: 'WC', category: 1 },
    { id: 2, title: 'Assembly', category: 1 },
  ],
  locationredirects: [
    { slug: 'hub-uuid-of-c-base', target: 20 },
    { slug: 'old-name-of-the-hall', target: 10 },
  ],
  locations: [
    {
      locationtype: 'space',
      id: 10,
      title: 'c3nav hall',
      label_override: 'H',
      point: at(2, 30, 20),
      effective_label_settings: { min_zoom: -10, max_zoom: 1.8, font_size: 24 },
    },
    {
      locationtype: 'space',
      id: 11,
      title: 'c3nav hall up',
      point: at(3, 30, 20),
      bounds: bounds(0, 10, 60, 30),
    },
    { locationtype: 'space', id: 12, title: 'North restroom', point: at(2, 3, 38) },
    { locationtype: 'space', id: 13, title: 'Room Prag', point: at(9, 30, 20) },
    {
      locationtype: 'space',
      id: 17,
      title: 'Lift Level 0',
      effective_icon: 'elevator',
      point: at(2, 50, 20),
    },
    {
      locationtype: 'space',
      id: 18,
      title: 'Lift Level 1',
      effective_icon: 'elevator',
      point: at(3, 50, 20),
    },
  ],
});

const meta = { instance: 'https://40c3.c3nav.de', fetchedAt: '2026-12-26T12:00:00.000Z' };
const overlay = (changes: Partial<C3navOverlay> = {}): C3navOverlay => ({
  description: '',
  baseUrl: 'https://40c3.c3nav.de',
  attribution: 'Map content: c3nav',
  permission: 'test',
  levels: { '0': 'eg', '1': 'og' },
  spaces: { h0: 'hall', h1: 'hall-og' },
  floors: [{ space: 'h1', clip: false }],
  escalatorsUp: { '30': 'east' },
  ...changes,
});
const build = (raw = bundle(), changes?: Partial<C3navOverlay>) =>
  overlayC3nav(base(), raw, projection, meta, overlay(changes));

describe('c3nav projection', () => {
  it('places a point of the map on the globe', () => {
    const { lat, lon } = c3navToWgs84(projection)(ORIGIN_ON_MAP);
    expect(lat).toBeCloseTo(origin.lat, 7);
    expect(lon).toBeCloseTo(origin.lon, 7);
  });

  it('knows the central meridian of a zone', () => {
    const { lat, lon } = utmToWgs84(33, 500_000, 0);
    expect(lat).toBeCloseTo(0, 9);
    expect(lon).toBeCloseTo(15, 9);
  });

  it('refuses a map without a georeference, or with another kind', () => {
    expect(() => c3navToWgs84({})).toThrow(/projection/);
    expect(() => c3navToWgs84({ ...projection, proj4: '+proj=merc +units=m' })).toThrow();
    const mirrored = [...projection.rotation_matrix!];
    mirrored[4] = -mirrored[4]!;
    expect(() => c3navToWgs84({ ...projection, rotation_matrix: mirrored })).toThrow(/rotation/);
  });
});

describe('overlayC3nav', () => {
  const { model, warnings } = build();
  const index = buildLocationIndex(model);

  it('gives a valid model and names both sources', () => {
    expect(validateVenueModel(model).errors).toEqual([]);
    expect(warnings.filter((warning) => !/restricted/.test(warning))).toEqual([]);
    expect(model.source).toMatchObject({
      kind: 'osm',
      license: 'ODbL-1.0',
      overlays: [{ kind: 'c3nav', instance: meta.instance, attribution: 'Map content: c3nav' }],
    });
  });

  it('keeps the levels it had in their place and appends the others, floors first', () => {
    expect(model.levels.map((l) => [l.id, l.name, l.baseAltitude, l.onTopOf])).toEqual([
      ['eg', 'Level 0', 0, undefined],
      ['og', 'Level 1', 7, undefined],
      ['c3nav:level:9', 'Level 2', 10, undefined],
      ['c3nav:level:5', 'Level 0-1', 3, 'eg'],
    ]);
  });

  it('moves everything into the frame of the model', () => {
    expect(index.anchor('c3nav:20')!.point[0]).toBeCloseTo(place([ox + 7, oy + 6.5])[0], 1);
    expect(index.anchor('c3nav:20')!.point[1]).toBeCloseTo(place([ox + 7, oy + 6.5])[1], 1);
    expect(pointInPolygon(index.anchor('c3nav:20')!.point, [outline])).toBe(true);
  });

  it('makes halls that both have one place, under both names', () => {
    expect(index.resolve('h0')).toBe('m:hall');
    expect(index.resolve('old-name-of-the-hall')).toBe('m:hall');
    expect(model.areas[0]).toMatchObject({ name: 'c-base', levelId: 'eg', spaceId: 'm:hall' });
    expect(index.resolve('hub-uuid-of-c-base')).toBe('c3nav:20');
    // c3nav's label where it has one; ours gives way to what is in the hall.
    expect(model.labels.map((l) => [l.locationId, l.text, l.maxZoom])).toEqual([
      ['m:hall-og', 'Hall', 1.8],
      ['m:hall', 'H', 1.8],
    ]);
  });

  it('finds rooms by their point, and toilets as points of interest', () => {
    expect(index.anchor(index.resolve('prag')!)).toMatchObject({ levelId: 'c3nav:level:9' });
    const toilet = model.pois.find((poi) => poi.id === 'c3nav:12');
    expect(toilet).toMatchObject({ name: 'North restroom', groups: ['Toilet', 'WC'] });
    // What was in the restroom stays, without a room it could name.
    expect(model.pois.find((poi) => poi.name === 'Dial-up')).not.toHaveProperty('spaceId');
  });

  it('takes a bounding box as the floor of an upper hall, and a floor around lone rooms', () => {
    const upper = model.floors.filter((f) => f.levelId === 'og');
    expect(upper).toHaveLength(1);
    expect(ringArea(upper[0]!.polygon[0]!)).toBeCloseTo(60 * 30, -1);
    expect(model.spaces.find((s) => s.id === 'm:hall-og')!.polygon).toEqual(upper[0]!.polygon);
    expect(model.floors.find((f) => f.levelId === 'eg')!.polygon).toEqual([outline]);
    expect(model.floors.every((f) => f.synthetic)).toBe(true);
  });

  it('joins a yard beside a hall to the hall', () => {
    const raw = bundle();
    raw.spaces.push({ ...space(19, 2, 'Yard', 'yard'), outside: true });
    raw.areas.push({
      id: 22,
      space: 19,
      groups: [],
      geometry: polygon(62, 5, 20, 20),
      title: 'Food',
    });
    const yard = build(raw).model.floors.filter((f) => f.levelId === 'eg' && f.id !== 'f0');
    expect(yard).toHaveLength(1);
    expect(yard[0]!.polygon[0]!.some((point) => pointInPolygon(point, [outline]))).toBe(true);
  });

  it('leaves out fire escapes, and holes beside the floor', () => {
    expect(model.stairs.map((stair) => stair.id)).toEqual(['c3nav:ramp:30:line']);
    expect(model.holes).toHaveLength(1);
  });

  it('makes flights of a staircase as the overlay says, without its handrail', () => {
    const raw = bundle();
    raw.spaces.push(space(23, 5, 'Space 23', 's:23'));
    for (let i = 0; i < 10; i++) {
      for (const y of [30, 32.5]) {
        raw.stairs.push({
          id: 100 + i + (y === 30 ? 0 : 10),
          space: 23,
          geometry: line([40 + i * 0.3, y], [40 + i * 0.3, y + 2]),
        });
      }
    }
    raw.lineobstacles.push({
      id: 60,
      space: 23,
      altitude: 0,
      height: 1,
      width: 0.1,
      geometry: line([40, 32.2], [42.7, 32.2]),
    });
    const drawn = build(raw, { staircases: { '23': { up: 'east', first: 'south' } } });
    const own = (flight: { id: string }) => flight.id.startsWith('c3nav:23:');
    expect(drawn.model.flights!.filter(own)).toMatchObject([
      { id: 'c3nav:23:flight:0', kind: 'stairs', bottom: -3, top: 0.5 },
      { id: 'c3nav:23:flight:1', kind: 'stairs', bottom: 0.5, top: 4 },
    ]);
    expect(
      drawn.model.stairs.filter((stair) => stair.flightId?.startsWith('c3nav:23:')),
    ).toHaveLength(20);
    expect(drawn.model.lineObstacles).toEqual([]);
    expect(validateVenueModel(drawn.model).errors).toEqual([]);

    const lines = build(raw);
    expect(lines.model.flights!.filter(own)).toEqual([]);
    expect(lines.model.lineObstacles).toHaveLength(1);
    expect(lines.warnings).toContainEqual(expect.stringContaining('c3nav:23: a staircase'));
  });

  it('turns escalators into one staircase and links elevators', () => {
    const [escalator] = model.stairs;
    expect(escalator!.levelId).toBe('c3nav:level:5');
    expect(escalator!.line.length).toBeGreaterThan(12);
    // The slope is what is drawn, not the flat ramp.
    expect(model.flights).toMatchObject([{ id: 'c3nav:ramp:30:flight', kind: 'escalator' }]);
    expect(escalator!.flightId).toBe('c3nav:ramp:30:flight');
    expect(model.ramps).toEqual([]);
    expect(model.elevators).toMatchObject([
      { name: 'Lift', stops: [{ levelId: 'eg' }, { levelId: 'og' }], confirmed: false },
    ]);
  });

  it('stops when the two maps no longer fit', () => {
    expect(() => build(bundle(), { levels: { '0': 'cellar' } })).toThrow(/no level cellar/);
    expect(() => build(bundle(), { levels: { '4': 'eg' } })).toThrow(/no level 4/);
    expect(() => build(bundle(), { spaces: { h0: 'barn' } })).toThrow(/no space barn/);
    const gone = build(bundle(), { spaces: { h0: 'hall', h1: 'hall-og', h9: 'hall' } });
    expect(gone.warnings).toContain('c3nav has no space h9 any more');
  });

  it('accepts the committed 40C3 overlay', () => {
    const read = (file: string) =>
      JSON.parse(readFileSync(new URL(`../../../events/40c3/${file}`, import.meta.url), 'utf8'));
    const parsed = c3navOverlaySchema.parse(read('c3nav-overlay.json'));
    const facts = read('venue-facts.json') as { levels: { id: string }[]; halls: { id: string }[] };
    const levels = facts.levels.map((l) => l.id);
    expect(levels).toEqual(expect.arrayContaining(Object.values(parsed.levels)));
    const halls = facts.halls.map((hall) => hall.id);
    for (const slug of Object.values(parsed.spaces))
      expect(halls).toContain(slug.replace(/-og$/, ''));
  });
});

describe('overlay geometry', () => {
  it('cuts a ring to a box', () => {
    const corner: Point2D[] = [
      [0, 0],
      [10, 0],
      [0, 10],
    ];
    const cut = clipToConvex(corner, rect(0, 0, 5, 5));
    expect(ringArea(cut)).toBeCloseTo(25, 5);
    expect(clipToConvex(corner, rect(20, 20, 5, 5))).toEqual([]);
  });

  it('draws the middle line of a turned ramp, a point per metre', () => {
    const turned = rect(0, 0, 10, 2).map(([x, y]): Point2D => [
      x * 0.8 - y * 0.6,
      x * 0.6 + y * 0.8,
    ]);
    const middle = rampLine(turned);
    expect(middle).toHaveLength(11);
    expect(middle[0]).toEqual([-0.6, 0.8]);
    expect(middle.at(-1)).toEqual([7.4, 6.8]);
  });
});
