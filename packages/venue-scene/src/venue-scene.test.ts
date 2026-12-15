import type { Polygon, VenueModel } from '@event-map/venue-model';
import { Mesh, MeshLambertMaterial, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildVenueScene, palette } from './venue-scene.ts';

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

  it('highlights the selected location', () => {
    const scene = buildVenueScene(model());
    const area = scene.root.getObjectByName('a1') as Mesh<never, MeshLambertMaterial>;
    scene.select('a1');
    expect(area.material.color.getHex()).toBe(palette.areaSelected);
    scene.select(null);
    expect(area.material.color.getHex()).toBe(palette.area);
    scene.dispose();
  });
});
