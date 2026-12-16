import { validateVenueModel, type VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { addHallDetails, hallDetailsSchema } from './halls.ts';

function model(): VenueModel {
  const square = [
    [
      [0, 0],
      [100, 0],
      [100, 50],
      [0, 50],
      [0, 0],
    ] as [number, number][],
  ];
  return {
    schemaVersion: 1,
    id: 'test',
    name: 'Test',
    source: {
      kind: 'osm',
      fetchedAt: '2026-12-16T00:00:00.000Z',
      license: 'ODbL-1.0',
      attribution: '© OpenStreetMap contributors',
      origin: { lat: 0, lon: 0 },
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
    ],
    floors: [{ id: 'messe:floor:hall-x', levelId: 'eg', polygon: square, synthetic: true }],
    spaces: [
      {
        id: 'messe:hall-x',
        levelId: 'eg',
        name: 'Hall X',
        slug: 'hall-x',
        outside: false,
        polygon: square,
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
    labels: [],
    aliases: {},
  };
}

/** The hall drawn rotated by 90°: the drawing's x axis runs north on the map. */
const details = (scale = 1) =>
  hallDetailsSchema.parse({
    description: 'test',
    id: 'hall-x',
    name: 'Hall X',
    levelId: 'eg',
    anchors: [
      { local: [0, 0], osmNode: 1 },
      { local: [50 / scale, 0], osmNode: 2 },
    ],
    walls: [
      {
        from: [0, 0],
        to: [50, 0],
        width: 0.5,
        height: 10,
        openings: [{ from: 20, to: 26, kind: 'gate', name: 'Gate 1' }],
      },
    ],
    columns: [{ at: [25, 20], size: 1 }],
    blocks: [{ rect: [0, 0, 4, 4], height: 3 }],
    pois: [{ name: 'Toilets', groups: ['Toilets'], at: [10, 5] }],
  });

// Node 1 at the hall's south-east corner, node 2 at its north-east corner.
const nodes: Record<number, [number, number]> = { 1: [100, 0], 2: [100, 50] };

describe('addHallDetails', () => {
  it('places walls with their openings, columns, blocks and points on the map', () => {
    const m = model();
    expect(addHallDetails(m, [details()], (id) => nodes[id] ?? null)).toEqual([]);
    // The wall runs north along x = 100, split at the gate.
    expect(m.lineObstacles.map((w) => w.line)).toEqual([
      [
        [100, 0],
        [100, 20],
      ],
      [
        [100, 26],
        [100, 50],
      ],
    ]);
    // Drawing y (up) points west on the map.
    expect(m.pois.map((p) => [p.name, p.groups, p.position, p.spaceId])).toEqual([
      ['Gate 1', ['Gate'], [100, 23], 'messe:hall-x'],
      ['Toilets', ['Toilets'], [95, 10], 'messe:hall-x'],
    ]);
    expect(m.columns[0]!.polygon[0]).toContainEqual([80.5, 25.5]);
    expect(m.obstacles[0]!.polygon[0]).toContainEqual([96, 4]);
    expect(validateVenueModel(m).errors).toEqual([]);
  });

  it('skips a drawing whose scale does not fit the outline', () => {
    const m = model();
    const warnings = addHallDetails(m, [details(1.1)], (id) => nodes[id] ?? null);
    expect(warnings).toHaveLength(1);
    expect(m.lineObstacles).toEqual([]);
  });

  it('adds stairs, elevators, holes and areas between two floors', () => {
    const m = model();
    m.levels.push({ ...m.levels[0]!, id: 'og', shortLabel: '1', baseAltitude: 7.5, order: 1 });
    m.floors.push({ ...m.floors[0]!, id: 'messe:floor:hall-x-og', levelId: 'og' });
    m.spaces.push({ ...m.spaces[0]!, id: 'messe:hall-x-og', levelId: 'og' });
    const upper = hallDetailsSchema.parse({
      ...details(),
      walls: [],
      levelId: 'og',
      holes: [{ name: 'Stair opening', rect: [10, 10, 20, 14] }],
      areas: [{ name: 'Lecture hall', groups: ['Lecture Hall'], rect: [30, 5, 45, 20] }],
      connections: [
        { kind: 'stairs', from: [20, 12], to: [10, 12], levels: ['eg', 'og'] },
        { kind: 'elevator', name: 'Lift', at: [40, 40], levels: ['eg', 'og'] },
        { kind: 'elevator', at: [40, 40], levels: ['og', 'eg'] },
      ],
    });
    const warnings = addHallDetails(m, [upper], (id) => nodes[id] ?? null);
    expect(warnings).toEqual([
      'hall details hall-x: connection 2 needs a lower and an upper floor',
    ]);
    expect(m.levels.map((level) => [level.id, level.kind, level.onTopOf])).toEqual([
      ['eg', 'floor', undefined],
      ['eg-og-stairs', 'intermediate', 'eg'],
      ['og', 'floor', undefined],
    ]);
    expect(m.stairs).toEqual([
      {
        id: 'hall:hall-x:stairs:0',
        levelId: 'eg-og-stairs',
        line: [
          [88, 20],
          [88, 10],
        ],
      },
    ]);
    expect(m.elevators.map((e) => [e.name, e.stops.map((stop) => stop.levelId)])).toEqual([
      ['Lift', ['eg', 'og']],
    ]);
    expect(m.holes.map((hole) => hole.levelId)).toEqual(['og']);
    expect(m.areas.map((area) => [area.name, area.spaceId])).toEqual([
      ['Lecture hall', 'messe:hall-x-og'],
    ]);
    expect(validateVenueModel(m).errors).toEqual([]);
  });

  it('adds a level of its own with floors and named rooms', () => {
    const m = model();
    const mezzanine = hallDetailsSchema.parse({
      ...details(),
      walls: [],
      levelId: 'x-mezzanine',
      level: {
        shortLabel: '0M',
        name: 'Mezzanine',
        onTopOf: 'eg',
        baseAltitude: 4,
        defaultHeight: 3,
      },
      floors: [{ rect: [0, 0, 10, 10] }],
      rooms: [{ name: 'Room 1', rect: [0, 0, 5, 10] }],
    });
    expect(addHallDetails(m, [mezzanine], (id) => nodes[id] ?? null)).toEqual([]);
    expect(m.levels.map((level) => [level.id, level.kind, level.onTopOf])).toEqual([
      ['eg', 'floor', undefined],
      ['x-mezzanine', 'intermediate', 'eg'],
    ]);
    expect(m.floors.filter((f) => f.levelId === 'x-mezzanine')).toHaveLength(1);
    expect(m.spaces.filter((s) => s.levelId === 'x-mezzanine').map((s) => s.name)).toEqual([
      'Room 1',
    ]);
    expect(validateVenueModel(m).errors).toEqual([]);
  });

  it('refuses openings that overlap', () => {
    const m = model();
    const bad = details();
    bad.walls[0]!.openings.push({ from: 22, to: 30, kind: 'door' });
    expect(addHallDetails(m, [bad], (id) => nodes[id] ?? null)).toHaveLength(1);
  });
});
