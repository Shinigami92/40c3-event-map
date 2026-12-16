import { describe, expect, it } from 'vitest';
import { ManualPositionProvider, type PositionStorage } from './manual-provider.ts';
import { isPossiblyOutdated, MANUAL_ACCURACY, type Position } from './position.ts';

class MemoryStorage implements PositionStorage {
  readonly data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, value);
  removeItem = (key: string) => void this.data.delete(key);
}

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (minutes: number) => (now += minutes * 60_000) };
};

describe('ManualPositionProvider', () => {
  it('sets, moves and clears a position and notifies listeners', () => {
    const time = clock();
    const provider = new ManualPositionProvider({ now: time.now });
    const seen: (Position | null)[] = [];
    provider.onPositionUpdate((p) => seen.push(p));

    provider.set('L0', [10, 20]);
    time.advance(3);
    provider.set('L1', [11, 21]);
    provider.clear();

    expect(seen).toEqual([
      { levelId: 'L0', point: [10, 20], accuracyMeters: 5, timestamp: 1_000_000, source: 'manual' },
      { levelId: 'L1', point: [11, 21], accuracyMeters: 5, timestamp: 1_180_000, source: 'manual' },
      null,
    ]);
    expect(provider.getCurrentPosition()).toBeNull();
  });

  it('keeps the chosen accuracy when moving and clamps it to sensible limits', () => {
    const provider = new ManualPositionProvider();
    provider.set('L0', [0, 0], 12);
    expect(provider.set('L0', [1, 1]).accuracyMeters).toBe(12);
    expect(provider.setAccuracy(1000)?.accuracyMeters).toBe(MANUAL_ACCURACY.max);
    expect(provider.setAccuracy(0)?.accuracyMeters).toBe(MANUAL_ACCURACY.min);
  });

  it('rejects invalid points', () => {
    const provider = new ManualPositionProvider();
    expect(() => provider.set('L0', [Number.NaN, 0])).toThrow();
  });

  it('marks old manual positions as possibly outdated until confirmed', () => {
    const time = clock();
    const provider = new ManualPositionProvider({ now: time.now });
    provider.set('L0', [0, 0]);
    time.advance(29);
    expect(isPossiblyOutdated(provider.getCurrentPosition()!, time.now())).toBe(false);
    time.advance(2);
    expect(isPossiblyOutdated(provider.getCurrentPosition()!, time.now())).toBe(true);
    provider.confirm();
    expect(isPossiblyOutdated(provider.getCurrentPosition()!, time.now())).toBe(false);
  });

  it('moves by steps, keeping the fix time, until the user confirms or places again', () => {
    const time = clock();
    const storage = new MemoryStorage();
    const provider = new ManualPositionProvider({ now: time.now, storage });
    provider.set('L0', [10, 20], 3);
    time.advance(20);
    const walked = provider.walk([12, 21], 4.2)!;
    expect(walked).toMatchObject({
      levelId: 'L0',
      point: [12, 21],
      accuracyMeters: 4.2,
      source: 'steps',
      fixedAt: 1_000_000,
    });
    time.advance(15);
    provider.walk([13, 21], 4.5);
    // 35 min since the fix, though the last step was just now.
    expect(isPossiblyOutdated(provider.getCurrentPosition()!, time.now())).toBe(true);
    expect(JSON.parse(storage.data.get('event-map:manual-position')!).source).toBe('steps');

    const confirmed = provider.confirm()!;
    expect(confirmed.source).toBe('manual');
    expect(confirmed).not.toHaveProperty('fixedAt');
    expect(isPossiblyOutdated(confirmed, time.now())).toBe(false);

    provider.walk([14, 21], 9);
    expect(provider.set('L1', [0, 0]).accuracyMeters).toBe(MANUAL_ACCURACY.default);
    expect(new ManualPositionProvider().walk([1, 1], 5)).toBeNull();
  });

  it('stores only the current position and restores it after a reload', async () => {
    const storage = new MemoryStorage();
    const time = clock();
    const first = new ManualPositionProvider({ storage, now: time.now });
    first.set('L0', [1, 2]);
    first.set('L0', [3, 4]);
    expect(storage.data.size).toBe(1);

    const second = new ManualPositionProvider({ storage, now: time.now });
    await second.start();
    expect(second.getCurrentPosition()?.point).toEqual([3, 4]);

    second.clear();
    expect(storage.data.size).toBe(0);
  });

  it('takes a position from the location service, which walking and confirming turn into steps and a manual fix', async () => {
    const storage = new MemoryStorage();
    const time = clock();
    const provider = new ManualPositionProvider({ storage, now: time.now });
    const located = provider.set('L0', [5, 6], 18, 'location');
    expect(located).toMatchObject({ source: 'location', accuracyMeters: 18 });

    const restored = new ManualPositionProvider({ storage, now: time.now });
    await restored.start();
    expect(restored.getCurrentPosition()).toMatchObject({ source: 'location', point: [5, 6] });

    time.advance(31);
    expect(isPossiblyOutdated(restored.getCurrentPosition()!, time.now())).toBe(true);
    expect(restored.walk([6, 6], 19)).toMatchObject({
      source: 'steps',
      fixedAt: located.timestamp,
    });
    expect(restored.confirm()?.source).toBe('manual');
  });

  it('discards stored positions that are too old or malformed', async () => {
    const storage = new MemoryStorage();
    const time = clock();
    new ManualPositionProvider({ storage, now: time.now }).set('L0', [1, 2]);
    time.advance(121);
    const restored = new ManualPositionProvider({ storage, now: time.now });
    await restored.start();
    expect(restored.getCurrentPosition()).toBeNull();
    expect(storage.data.size).toBe(0);

    storage.setItem('event-map:manual-position', '{"levelId":1}');
    await restored.start();
    expect(restored.getCurrentPosition()).toBeNull();
  });
});
