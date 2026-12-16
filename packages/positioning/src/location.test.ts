import { describe, expect, it } from 'vitest';
import { LOCATION_FIX, locationFix, shouldTakeLocation } from './location.ts';
import type { Position } from './position.ts';

describe('locationFix', () => {
  it('accepts a precise reading at the venue', () => {
    expect(locationFix([10, 20], 12, 0)).toEqual({ ok: true, point: [10, 20], accuracyMeters: 12 });
    expect(locationFix([10, 20], LOCATION_FIX.maxAccuracy, 40).ok).toBe(true);
  });

  it('refuses a reading away from the venue', () => {
    expect(locationFix([5000, 0], 5, 4800)).toMatchObject({ ok: false, reason: 'away' });
  });

  it('refuses an imprecise reading', () => {
    expect(locationFix([10, 20], 120, 0)).toMatchObject({
      ok: false,
      reason: 'imprecise',
      accuracyMeters: 120,
    });
  });

  it('refuses readings without a usable accuracy or distance', () => {
    expect(locationFix([10, 20], Number.NaN, 0).ok).toBe(false);
    expect(locationFix([10, 20], 5, Number.POSITIVE_INFINITY).ok).toBe(false);
  });
});

describe('shouldTakeLocation', () => {
  const at = (source: Position['source'], accuracyMeters: number): Position => ({
    levelId: 'L0',
    point: [0, 0],
    accuracyMeters,
    timestamp: 0,
    source,
  });

  it('takes the first reading and replaces earlier readings', () => {
    expect(shouldTakeLocation(null, 40)).toBe(true);
    expect(shouldTakeLocation(at('location', 5), 40)).toBe(true);
  });

  it('replaces a confirmed or walked position only with a reading at least as precise', () => {
    expect(shouldTakeLocation(at('manual', 5), 12)).toBe(false);
    expect(shouldTakeLocation(at('steps', 8), 12)).toBe(false);
    expect(shouldTakeLocation(at('steps', 14), 12)).toBe(true);
    expect(shouldTakeLocation(at('manual', 12), 12)).toBe(true);
  });
});
