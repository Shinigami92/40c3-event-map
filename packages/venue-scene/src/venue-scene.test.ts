import type { Polygon, VenueModel } from '@event-map/venue-model';
import { Box3, Mesh, MeshLambertMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildVenueScene, groupDisplayLevels, palette } from './venue-scene.ts';

const square = (x: number, y: number, size: number): Polygon => [
  [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ],
];

const model = (): VenueModel => ({
  schemaVersion: 1,
  id: 'test',
  name: 'Test venue',
  source: { kind: 'c3nav', instance: 'x', fetchedAt: 'x', license: null, notes: [] },
  levels: [
    {
      id: 'L0',
      shortLabel: '0',
      name: 'Ground',
      baseAltitude: 10,
      defaultHeight: 4,
      kind: 'floor',
      order: 0,
    },
    {
      id: 'L01',
      shortLabel: '0-1',
      name: '0 → 1',
      baseAltitude: 11,
      defaultHeight: 3,
      kind: 'intermediate',
      onTopOf: 'L0',
      order: 1,
    },
    {
      id: 'L1',
      shortLabel: '1',
      name: 'First',
      baseAltitude: 15,
      defaultHeight: 4,
      kind: 'floor',
      order: 2,
    },
  ],
  floors: [
    { id: 'f0', levelId: 'L0', polygon: square(0, 0, 100), synthetic: true },
    { id: 'f1', levelId: 'L1', polygon: square(0, 0, 50), synthetic: true },
  ],
  spaces: [],
  areas: [
    { id: 'a1', levelId: 'L0', groups: ['Assembly'], polygon: square(10, 10, 10), name: 'Stage' },
  ],
  obstacles: [{ id: 'o1', levelId: 'L0', polygon: square(50, 50, 2), altitude: 0, height: 1 }],
  lineObstacles: [
    {
      id: 'lo1',
      levelId: 'L0',
      line: [
        [0, 0],
        [10, 0],
        [10, 5],
      ],
      width: 0.2,
      altitude: 0,
      height: 1,
    },
  ],
  columns: [{ id: 'c1', levelId: 'L0', polygon: square(70, 70, 1) }],
  holes: [],
  ramps: [],
  stairs: [
    {
      id: 's1',
      levelId: 'L01',
      line: [
        [30, 30],
        [30, 32],
      ],
    },
  ],
  pois: [{ id: 'p1', levelId: 'L0', groups: [], position: [80, 20], name: 'Info desk' }],
  elevators: [],
  labels: [],
  aliases: {},
});

/** A ray straight down onto venue point (x, y), north being -z in world space. */
const rayDownAt = (x: number, y: number) =>
  new Raycaster(new Vector3(x, 100, -y), new Vector3(0, -1, 0));

describe('buildVenueScene', () => {
  it('groups intermediate levels with the floor they sit on', () => {
    const scene = buildVenueScene(model());
    expect(scene.displayLevels.map((d) => [d.id, d.members.map((m) => m.id)])).toEqual([
      ['L0', ['L0', 'L01']],
      ['L1', ['L1']],
    ]);
  });

  it('draws escalators and stairs as slopes from floor to floor, on both floors', () => {
    const flat = buildVenueScene(model());
    const venue = model();
    const flight = { levelId: 'L01', from: [20, 30], to: [36, 30], bottom: -1, top: 4 } as const;
    venue.flights = [
      { ...flight, id: 'e', kind: 'escalator', from: [20, 30], to: [36, 30], width: 2.8 },
      {
        ...flight,
        id: 's',
        kind: 'stairs',
        from: [20, 35],
        to: [26, 35],
        width: 2,
        steps: Array.from({ length: 21 }, (_, i) => i * 0.3),
      },
    ];
    venue.stairs[0]!.flightId = 's';
    const scene = buildVenueScene(venue);
    const [ground, first] = scene.displayLevels;
    scene.root.updateMatrixWorld(true);
    // The first floor is 5 m up. Three handrails: at the sides and between the two lanes.
    for (const floor of [ground!, first!]) {
      for (const name of ['escalators', 'staircases']) {
        const box = new Box3().setFromObject(floor.group.getObjectByName(name)!);
        expect(box.min.y).toBeCloseTo(0);
        expect(box.max.y).toBeCloseTo(5, 0);
      }
      const escalator = new Box3().setFromObject(floor.group.getObjectByName('escalators')!);
      expect([escalator.min.x, escalator.max.x]).toEqual([20, 36].map((x) => expect.closeTo(x)));
      expect([escalator.min.z, escalator.max.z]).toEqual(
        [-31.4, -28.6].map((z) => expect.closeTo(z)),
      );
      const down = rayDownAt(21, 30.7);
      const up = rayDownAt(35, 30.7);
      const mesh = floor.group.getObjectByName('escalators')!;
      expect(down.intersectObject(mesh)[0]!.point.y).toBeLessThan(0.5);
      expect(up.intersectObject(mesh)[0]!.point.y).toBeGreaterThan(4.5);
    }
    // Where the floor is does not change, and the steps are not drawn again as lines.
    expect(first!.bounds).toEqual(flat.displayLevels[1]!.bounds);
    expect(ground!.group.getObjectByName('stairs')).toBeUndefined();
  });

  it('draws both flights of a staircase that turns and its landing, on both floors', () => {
    const venue = model();
    const steps = Array.from({ length: 11 }, (_, i) => i * 0.3);
    const flight = { levelId: 'L01', kind: 'stairs', width: 2, steps } as const;
    venue.flights = [
      {
        ...flight,
        id: 'one',
        from: [20, 30],
        to: [23, 30],
        bottom: -1,
        top: 1.5,
        landing: [
          [
            [23, 29],
            [25, 29],
            [25, 33.5],
            [23, 33.5],
          ],
        ],
      },
      { ...flight, id: 'two', from: [23, 32.5], to: [20, 32.5], bottom: 1.5, top: 4 },
    ];
    const scene = buildVenueScene(venue);
    scene.root.updateMatrixWorld(true);
    for (const floor of scene.displayLevels) {
      const mesh = floor.group.getObjectByName('staircases')!;
      const heightAt = (x: number, y: number) => rayDownAt(x, y).intersectObject(mesh)[0]!.point.y;
      expect(heightAt(20.1, 30)).toBeLessThan(0.5);
      expect(heightAt(24, 30)).toBeCloseTo(2.5, 0);
      expect(heightAt(24, 33)).toBeCloseTo(2.5, 0);
      expect(heightAt(20.1, 32.5)).toBeGreaterThan(4.5);
    }
  });

  it('sorts the floors by order, whatever the order of the list', () => {
    const [ground, between, first] = model().levels;
    const grouped = groupDisplayLevels([first!, ground!, between!]);
    expect(grouped.map((members) => members.map((l) => l.id))).toEqual([['L0', 'L01'], ['L1']]);
  });

  it('places levels relative to the lowest altitude, with north towards -z', () => {
    const scene = buildVenueScene(model());
    const [ground, first] = scene.displayLevels;
    expect(ground!.bounds.min.y).toBeCloseTo(-0.2); // floor slab below the walking surface
    expect(ground!.bounds.min.z).toBeCloseTo(-100); // venue y = 100 m north
    expect(ground!.bounds.max.x).toBeCloseTo(100);
    expect(first!.bounds.max.y).toBeCloseTo(5);
  });

  it('shows the active level and optionally the levels below as context', () => {
    const scene = buildVenueScene(model());
    const [ground, first] = scene.displayLevels;
    scene.showLevel('L0');
    expect([ground!.group.visible, first!.group.visible]).toEqual([true, false]);
    scene.showLevel('L1', { showBelow: true });
    expect([ground!.group.visible, first!.group.visible]).toEqual([true, true]);
    const floorMesh = ground!.group.getObjectByName('floors') as Mesh;
    expect((floorMesh.material as { opacity: number }).opacity).toBeLessThan(1);
  });

  it('ends columns below the floor above', () => {
    const venue = model();
    const [ground, , first] = venue.levels;
    venue.columns = [{ id: 'column', levelId: 'L0', polygon: square(5, 5, 1) }];
    const top = () => {
      const columns = buildVenueScene(venue).displayLevels[0]!.group.getObjectByName('columns');
      return new Box3().setFromObject(columns!).max.y;
    };
    const gap = first!.baseAltitude - ground!.baseAltitude;
    ground!.defaultHeight = gap;
    expect(top()).toBeLessThan(gap - 0.2);
    ground!.defaultHeight = gap - 1;
    expect(top()).toBeCloseTo(gap - 1);
  });

  it('knows a height nothing rises above, enlarged markers included', () => {
    const scene = buildVenueScene(model());
    scene.setFriends([
      { id: 'a', levelId: 'L1', point: [10, 10], accuracyMeters: 5, color: 1, lastKnown: false },
    ]);
    for (const scale of [1, 6]) {
      scene.setMarkerScale(scale);
      expect(scene.topY()).toBeGreaterThanOrEqual(new Box3().setFromObject(scene.root).max.y);
    }
  });

  it('picks areas and POIs on the active level only', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    expect(scene.pick(rayDownAt(15, 15))).toMatchObject({ kind: 'area', area: { name: 'Stage' } });
    expect(scene.pick(rayDownAt(80, 20))).toMatchObject({
      kind: 'poi',
      poi: { name: 'Info desk' },
    });
    expect(scene.pick(rayDownAt(40, 40))).toBeNull();
    scene.showLevel('L1');
    expect(scene.pick(rayDownAt(15, 15))).toBeNull();
  });

  it('picks the room for a nameless or tiny area, and for bare floor in its outline', () => {
    const venue = model();
    venue.spaces = [
      { id: 'hall', levelId: 'L0', outside: false, name: 'Hall 3', polygon: square(0, 0, 60) },
    ];
    venue.areas = [
      { ...venue.areas[0]!, spaceId: 'hall' },
      { id: 'zone', levelId: 'L0', spaceId: 'hall', groups: ['Zone'], polygon: square(30, 30, 10) },
    ];
    const scene = buildVenueScene(venue);
    scene.showLevel('L0');
    const hall = { kind: 'location', locationId: 'hall' };
    // The 10 m square is about 14 m across: 2 px per metre shows it large enough, 1 does not.
    expect(scene.pick(rayDownAt(15, 15), () => 2)).toMatchObject({ kind: 'area' });
    expect(scene.pick(rayDownAt(15, 15), () => 1)).toEqual(hall);
    expect(scene.pick(rayDownAt(35, 35))).toEqual(hall);
    expect(scene.pick(rayDownAt(50, 5))).toEqual(hall);
    expect(scene.pick(rayDownAt(80, 80))).toBeNull();
  });

  it('highlights the selected location', () => {
    const scene = buildVenueScene(model());
    const area = scene.root.getObjectByName('a1') as Mesh<never, MeshLambertMaterial>;
    scene.select('a1');
    expect(area.material.color.getHex()).toBe(palette.selected);
    scene.select(null);
    expect(area.material.color.getHex()).toBe(palette.area);
    scene.dispose();
  });

  it('places event pins, tints areas by status and picks pins first', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    scene.setEventMarkers([
      { locationId: 'a1', levelId: 'L0', point: [15, 15], status: 'now' },
      { locationId: 'p1', levelId: 'L0', point: [80, 20], status: 'soon' },
    ]);
    const area = scene.root.getObjectByName('a1') as Mesh<never, MeshLambertMaterial>;
    expect(area.material.color.getHex()).toBe(palette.areaNow);
    expect(scene.pick(rayDownAt(15, 15))).toMatchObject({
      kind: 'marker',
      marker: { locationId: 'a1', status: 'now' },
    });
    scene.setEventMarkers([]);
    expect(area.material.color.getHex()).toBe(palette.area);
    expect(scene.pick(rayDownAt(15, 15))).toMatchObject({ kind: 'area' });
  });

  it('converts venue points to world positions and finds display levels', () => {
    const scene = buildVenueScene(model());
    const position = scene.worldPosition('L01', [3, 4]);
    expect(position.x).toBeCloseTo(3);
    expect(position.y).toBeCloseTo(1);
    expect(position.z).toBeCloseTo(-4);
    expect(scene.displayLevelOf('L01')?.id).toBe('L0');
  });

  it('turns floor taps into venue points on the active level', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    const hit = scene.pickFloor(rayDownAt(20, 30))!;
    expect(hit.levelId).toBe('L0');
    expect(hit.onFloor).toBe(true);
    expect(hit.point[0]).toBeCloseTo(20);
    expect(hit.point[1]).toBeCloseTo(30);
    // Next to the known floor: still accepted, but flagged.
    expect(scene.pickFloor(rayDownAt(110, 50))).toMatchObject({ levelId: 'L0', onFloor: false });
    expect(scene.pickFloor(rayDownAt(500, 500))).toBeNull();
  });

  it('shows the own position on its level only and makes it pickable', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    scene.setOwnPosition({ levelId: 'L0', point: [40, 40], accuracyMeters: 8, outdated: false });
    const marker = scene.root.getObjectByName('own-position')!;
    expect(marker.visible).toBe(true);
    expect(scene.pick(rayDownAt(40, 40))).toEqual({ kind: 'self' });
    scene.showLevel('L1');
    expect(marker.visible).toBe(false);
    scene.setOwnPosition(null);
    expect(scene.root.getObjectByName('own-position')).toBeUndefined();
  });

  it('draws route legs on their floors and stair arrows, and removes them again', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    scene.setRoute({
      legs: [
        {
          levelId: 'L0',
          points: [
            [5, 5],
            [30, 30],
          ],
        },
        {
          levelId: 'L1',
          points: [
            [30, 30],
            [40, 40],
          ],
        },
      ],
      transitions: [{ fromLevelId: 'L0', toLevelId: 'L1', point: [30, 30], direction: 'up' }],
    });
    const names = (levelName: string) =>
      scene.root
        .getObjectByName(levelName)!
        .children.map((c) => c.name)
        .filter((n) => n.startsWith('route'));
    expect(names('level:L0')).toEqual(['route', 'route-stairs']);
    expect(names('level:L1')).toEqual(['route', 'route-arrival']);
    expect(scene.root.getObjectByName('level:L1')!.getObjectByName('route')!.visible).toBe(false);
    scene.showLevel('L1');
    expect(scene.root.getObjectByName('level:L1')!.getObjectByName('route')!.visible).toBe(true);
    scene.setRoute(null);
    expect(names('level:L0')).toEqual([]);
  });

  it('shows friends on their level, reuses them and picks them', () => {
    const scene = buildVenueScene(model());
    scene.showLevel('L0');
    const friend = (id: string, levelId: string, lastKnown = false) => ({
      id,
      levelId,
      point: [10, 10] as [number, number],
      accuracyMeters: 4,
      color: 0xff9f43,
      lastKnown,
    });
    scene.setFriends([friend('a', 'L0'), friend('b', 'L1', true)]);
    const a = scene.root.getObjectByName('friend:a')!;
    const b = scene.root.getObjectByName('friend:b')!;
    expect([a.visible, b.visible]).toEqual([true, false]);
    scene.setFriends([friend('a', 'L0'), friend('b', 'L1', true)]);
    expect(scene.root.getObjectByName('friend:a')).toBe(a);

    const origin = scene.worldPosition('L0', [10, 10]).add(new Vector3(0, 50, 0));
    const hit = scene.pick(new Raycaster(origin, new Vector3(0, -1, 0)));
    expect(hit).toEqual({ kind: 'friend', friendId: 'a' });

    scene.setFriends([]);
    expect(scene.root.getObjectByName('friend:a')).toBeUndefined();
  });
});
