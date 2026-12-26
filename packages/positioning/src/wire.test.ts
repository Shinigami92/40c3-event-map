import { describe, expect, it } from 'vitest';
import { isPossiblyOutdated, type Position } from './position.ts';
import { createVenueWire, VENUE_MARGIN_M } from './wire.ts';

const square = (x: number, y: number, size: number) => [
  [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ] as [number, number][],
];
const level = (id: string, order: number) => ({
  id,
  shortLabel: id,
  name: id,
  baseAltitude: order * 5,
  defaultHeight: 4,
  kind: 'floor' as const,
  order,
});
const model = {
  levels: [level('ground', 0), level('first', 1), level('roof', 2)],
  floors: [{ id: 'f0', levelId: 'ground', polygon: square(0, 0, 100), synthetic: false }],
  spaces: [
    { id: 's1', levelId: 'first', outside: false, polygon: square(-20, 10, 30) },
    { id: 's2', levelId: 'first', outside: false },
  ],
  areas: [{ id: 'a1', levelId: 'ground', groups: [], polygon: square(90, 90, 40) }],
};
const NOW = 1_798_459_200_000;
const position = (over: Partial<Position> = {}): Position => ({
  levelId: 'first',
  point: [12.3456, -7.0004],
  accuracyMeters: 4.25,
  timestamp: NOW - 1_000,
  source: 'manual',
  ...over,
});

describe('positions on the wire', () => {
  const wire = createVenueWire(model);

  it('frames the venue by its outlines and a margin', () => {
    expect(wire.frame).toEqual({
      floors: 3,
      minXMm: (-20 - VENUE_MARGIN_M) * 1000,
      minYMm: (0 - VENUE_MARGIN_M) * 1000,
      maxXMm: (130 + VENUE_MARGIN_M) * 1000,
      maxYMm: (130 + VENUE_MARGIN_M) * 1000,
    });
  });

  it('maps a position to the payload and back', () => {
    const fix = wire.toWire(position(), NOW)!;
    expect(fix).toEqual({
      floorIndex: 1,
      xMm: 12_346,
      yMm: -7_000,
      accuracyCentimetres: 425,
      source: 0,
      approximate: false,
      outdated: false,
    });
    expect(wire.fromWire(fix, NOW)).toEqual({
      levelId: 'first',
      point: [12.346, -7],
      accuracyMeters: 4.25,
      timestamp: NOW,
      source: 'manual',
    });
  });

  it('carries the source, and says so when the position is approximate or may be outdated', () => {
    expect(wire.toWire(position({ source: 'steps' }), NOW)!.source).toBe(1);
    expect(wire.toWire(position({ source: 'location' }), NOW)!.source).toBe(2);
    expect(wire.toWire(position({ source: 'sensor' }), NOW)!.source).toBe(2);
    expect(wire.toWire(position({ approximate: true }), NOW)!.approximate).toBe(true);
    // Set by hand 31 minutes ago, though it is sent now.
    const old = position({ timestamp: NOW - 31 * 60_000 });
    expect(wire.toWire(old, NOW)!.outdated).toBe(true);
    const walked = position({ source: 'steps', fixedAt: NOW - 31 * 60_000 });
    expect(wire.toWire(walked, NOW)!.outdated).toBe(true);
    const received = wire.fromWire(
      { ...wire.toWire(old, NOW)!, source: 1, approximate: true },
      NOW,
    );
    expect(received).toMatchObject({ source: 'steps', approximate: true, outdated: true });
    // The receiver sees the time of sending, so only the flag can tell it.
    expect(isPossiblyOutdated(received!, NOW)).toBe(true);
    expect(isPossiblyOutdated({ ...received!, outdated: false }, NOW)).toBe(false);
    expect(wire.fromWire({ ...wire.toWire(old, NOW)!, source: 2 }, NOW)!.source).toBe('location');
  });

  it('keeps the accuracy within what the payload carries', () => {
    const accuracy = (accuracyMeters: number) =>
      wire.toWire(position({ accuracyMeters }), NOW)!.accuracyCentimetres;
    expect(accuracy(0.2)).toBe(100);
    expect(accuracy(0)).toBe(100);
    expect(accuracy(5_000)).toBe(100_000);
    expect(accuracy(Number.NaN)).toBe(100_000);
    expect(accuracy(Infinity)).toBe(100_000);
  });

  it('does not send simulated positions, unknown levels or places outside the venue', () => {
    expect(wire.toWire(position({ source: 'simulated' }), NOW)).toBeNull();
    expect(wire.toWire(position({ levelId: 'cellar' }), NOW)).toBeNull();
    expect(wire.toWire(position({ point: [130 + VENUE_MARGIN_M, 0] }), NOW)).not.toBeNull();
    expect(wire.toWire(position({ point: [130.01 + VENUE_MARGIN_M, 0] }), NOW)).toBeNull();
    expect(wire.toWire(position({ point: [0, -0.01 - VENUE_MARGIN_M] }), NOW)).toBeNull();
    expect(wire.toWire(position({ point: [Number.NaN, 0] }), NOW)).toBeNull();
    expect(wire.toWire(position({ point: [0, Infinity] }), NOW)).toBeNull();
  });

  it('keeps the numbers of the levels when a newer map appends some', () => {
    const newer = createVenueWire({
      ...model,
      levels: [...model.levels, level('between', 0.5), level('tower', 3)],
    });
    for (const { id } of model.levels) {
      const fix = wire.toWire(position({ levelId: id }), NOW)!;
      expect(newer.toWire(position({ levelId: id }), NOW)).toEqual(fix);
      expect(newer.fromWire(fix, NOW)?.levelId).toBe(id);
    }
    // A phone with the older map leaves out what it cannot place.
    const added = newer.toWire(position({ levelId: 'tower' }), NOW)!;
    expect(wire.fromWire(added, NOW)).toBeNull();
  });

  it('shows no position on a floor the venue does not have', () => {
    const fix = wire.toWire(position(), NOW)!;
    expect(wire.fromWire({ ...fix, floorIndex: 3 }, NOW)).toBeNull();
    expect(wire.fromWire({ ...fix, floorIndex: 2 }, NOW)!.levelId).toBe('roof');
  });

  it('sends and accepts nothing for a venue without outlines', () => {
    const empty = createVenueWire({ ...model, floors: [], spaces: [], areas: [] });
    expect(empty.frame.floors).toBe(0);
    expect(empty.toWire(position({ point: [0, 0] }), NOW)).toBeNull();
  });
});
