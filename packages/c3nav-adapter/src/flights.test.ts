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

  it('leaves ramps on a floor alone', () => {
    const flat = input({ ramps: [on('ground', 'r', rect(20, 10, 16, 1.2))] });
    expect(buildFlights(flat)).toMatchObject({ flights: [], warnings: [] });
  });
});
