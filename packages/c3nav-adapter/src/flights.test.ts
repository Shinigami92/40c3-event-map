import type { Point2D, Polygon, VenueLevel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { buildFlights, rampLineId, type FlightInput } from './flights.ts';

const level = (id: string, baseAltitude: number, onTopOf?: string): VenueLevel => ({
  id,
  shortLabel: id,
  name: id,
  baseAltitude,
  defaultHeight: 3,
  kind: onTopOf ? 'intermediate' : 'floor',
  ...(onTopOf ? { onTopOf } : {}),
  order: baseAltitude,
});
const rect = (x: number, y: number, width: number, height: number): Polygon => [
  [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ],
];
const on = (levelId: string, id: string, polygon: Polygon) => ({ id, levelId, polygon });
/** Step lines across the direction east, 0.3 m apart. */
const steps = (count: number, x: number, y: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `step${i}`,
    levelId: 'between',
    line: [
      [x + i * 0.3, y],
      [x + i * 0.3, y + 2],
    ] as Point2D[],
  }));

/** An escalator from x = 20 to 36 on the way from the ground to the first floor. */
const input = (changes: Partial<FlightInput> = {}): FlightInput => ({
  levels: [level('ground', 0), level('first', 7), level('between', 3, 'ground'), level('z', 2)],
  floors: [on('first', 'f', rect(0, 0, 60, 40))],
  holes: [on('first', 'h', rect(23, 5, 13, 10))],
  ramps: [on('between', 'r', rect(20, 10, 16, 1.2))],
  stairs: [],
  obstacles: [],
  ...changes,
});

describe('buildFlights', () => {
  it('takes the end under the floor above as the low one', () => {
    const { flights, replaced, warnings, flightOfStair } = buildFlights(input());
    expect(flights).toEqual([
      {
        id: 'r:flight',
        levelId: 'between',
        kind: 'escalator',
        from: [20, 10.6],
        to: [36, 10.6],
        width: 1.2,
        bottom: -3,
        top: 4,
      },
    ]);
    expect(replaced).toEqual(new Set(['r']));
    expect(flightOfStair.get(rampLineId('r'))).toBe('r:flight');
    expect(warnings).toEqual([]);

    const mirrored = buildFlights(input({ holes: [on('first', 'h', rect(20, 5, 13, 10))] }));
    expect(mirrored.flights[0]).toMatchObject({ from: [36, 10.6], to: [20, 10.6] });
  });

  it('takes the end next to the floor above as the high one', () => {
    const beside = input({ floors: [on('first', 'f', rect(0, 0, 19, 40))], holes: [] });
    const { flights, warnings } = buildFlights(beside);
    expect(flights[0]).toMatchObject({ from: [36, 10.6], to: [20, 10.6] });
    expect(warnings).toEqual([]);
  });

  it('warns when the floor above does not tell, unless the overlay does', () => {
    const holes = [on('first', 'h', rect(19, 5, 18, 10))];
    expect(buildFlights(input({ holes })).warnings).toHaveLength(1);
    const east = buildFlights(input({ holes, up: { r: 'east' } }));
    const west = buildFlights(input({ holes, up: { r: 'west' } }));
    expect(east.warnings).toEqual([]);
    expect(east.flights[0]!.to).toEqual([36, 10.6]);
    expect(west.flights[0]!.to).toEqual([20, 10.6]);
  });

  it('gives the stairs beside it the same direction, and stands for their handrails', () => {
    const { flights, replaced, flightOfStair } = buildFlights(
      input({
        stairs: [...steps(20, 21, 13), { ...steps(1, 50, 30)[0]!, id: 'elsewhere' }],
        obstacles: [
          on('between', 'rail', rect(20, 9.9, 16, 0.2)),
          on('between', 'stair-rail', rect(20.5, 12.9, 7, 0.2)),
          on('between', 'desk', rect(20, 20, 3, 1)),
          on('ground', 'table', rect(24, 10, 1, 1)),
        ],
      }),
    );
    expect(flights[1]).toMatchObject({
      id: 'r:stairs',
      kind: 'stairs',
      from: [21, 14],
      to: [26.7, 14],
      width: 2,
      bottom: -3,
      top: 4,
    });
    expect(flights[1]!.steps).toHaveLength(20);
    expect(flights[1]!.steps!.slice(0, 2)).toEqual([0, 0.3]);
    expect(replaced).toEqual(new Set(['r', 'rail', 'stair-rail']));
    expect(flightOfStair.get('step3')).toBe('r:stairs');
    expect(flightOfStair.has('elsewhere')).toBe(false);
  });

  describe('staircases on their own', () => {
    /** Two flights side by side, 10 steps each: y = 10 to 12 and y = 12.5 to 14.5. */
    const turning = (changes: Partial<FlightInput> = {}) => {
      const lane = (name: string, y: number) =>
        steps(10, 20, y).map((step) => ({ ...step, id: `${name}${step.id}`, staircase: 's' }));
      return input({
        ramps: [],
        stairs: [...lane('south', 10), ...lane('north', 12.5)],
        ...changes,
      });
    };

    it('goes up one flight, over a landing and back up the other', () => {
      const { flights, warnings, flightOfStair, replaced } = buildFlights(
        turning({
          staircases: { s: { up: 'east', first: 'south' } },
          lineObstacles: [
            {
              id: 'rail',
              levelId: 'between',
              line: [
                [20, 12.2],
                [23, 12.2],
              ],
            },
            {
              id: 'fence',
              levelId: 'between',
              line: [
                [20, 12.2],
                [40, 12.2],
              ],
            },
            {
              id: 'below',
              levelId: 'ground',
              line: [
                [20, 12.2],
                [23, 12.2],
              ],
            },
          ],
        }),
      );
      expect(warnings).toEqual([]);
      expect(flights).toMatchObject([
        { id: 's:flight:0', kind: 'stairs', width: 2, bottom: -3, top: 0.5 },
        { id: 's:flight:1', kind: 'stairs', width: 2, bottom: 0.5, top: 4 },
      ]);
      const [one, two] = flights;
      expect([one!.from, one!.to]).toEqual([
        [20, 11],
        [22.7, 11],
      ]);
      expect([two!.from, two!.to]).toEqual([
        [22.7, 13.5],
        [20, 13.5],
      ]);
      expect(two!.steps!.slice(0, 2)).toEqual([0, 0.3]);
      // From where the flights end, as deep as they are wide, over both of them.
      expect(two!.landing).toBeUndefined();
      const corners = one!.landing![0]!;
      expect(corners).toHaveLength(4);
      expect(corners.map(([x]) => x).sort()).toEqual([22.7, 22.7, 24.7, 24.7]);
      expect(corners.map(([, y]) => y).sort()).toEqual([10, 10, 14.5, 14.5]);
      expect(flightOfStair.get('southstep2')).toBe('s:flight:0');
      expect(flightOfStair.get('northstep2')).toBe('s:flight:1');
      expect(replaced).toEqual(new Set(['rail']));
    });

    it('begins on the side and in the direction it is told', () => {
      const { flights } = buildFlights(
        turning({ staircases: { s: { up: 'west', first: 'north' } } }),
      );
      expect(flights[0]).toMatchObject({ from: [22.7, 13.5], to: [20, 13.5], bottom: -3 });
      expect(flights[1]).toMatchObject({ from: [20, 11], to: [22.7, 11], top: 4 });
    });

    it('takes a straight one from floor to floor, without a landing', () => {
      const stairs = steps(12, 20, 10).map((step) => ({ ...step, staircase: 's' }));
      const { flights } = buildFlights(turning({ stairs, staircases: { s: { up: 'east' } } }));
      expect(flights).toHaveLength(1);
      expect(flights[0]).toMatchObject({ from: [20, 11], bottom: -3, top: 4 });
      expect(flights[0]).not.toHaveProperty('landing');
    });

    it('stays lines, with a warning, when nobody says how to climb it', () => {
      for (const staircases of [undefined, { s: { up: 'east' as const } }]) {
        const result = buildFlights(turning(staircases ? { staircases } : {}));
        expect(result.flights).toEqual([]);
        expect(result.flightOfStair.size).toBe(0);
        expect(result.warnings).toHaveLength(1);
      }
    });

    it('warns about a hint for a staircase that is gone', () => {
      const { warnings } = buildFlights(input({ staircases: { s: { up: 'east' } } }));
      expect(warnings).toEqual([expect.stringContaining('no staircase of that name')]);
    });
  });

  it('leaves ramps on a floor alone', () => {
    const flat = input({ ramps: [on('ground', 'r', rect(20, 10, 16, 1.2))] });
    expect(buildFlights(flat)).toMatchObject({ flights: [], warnings: [] });
  });
});
