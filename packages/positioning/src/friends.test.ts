import { describe, expect, it } from 'vitest';
import { FriendStore, friendStatus, type FriendProfile, type FriendState } from './friends.ts';
import type { Position } from './position.ts';

const profile: FriendProfile = { id: 'a', name: 'Otter', color: 0xff9f43, simulated: true };
const at = (timestamp: number, x = 0): Position => ({
  levelId: 'L0',
  point: [x, 0],
  accuracyMeters: 3,
  timestamp,
  source: 'simulated',
});
const state = (overrides: Partial<FriendState>): FriendState => ({
  profile,
  connected: true,
  sharing: true,
  position: at(1_000),
  retainUntil: null,
  ...overrides,
});

describe('friendStatus', () => {
  it('is live while connected and recent', () => {
    expect(friendStatus(state({}), 10_000)).toBe('live');
    expect(friendStatus(state({}), 17_000)).toBe('hidden');
  });

  it('keeps an old position only within the sender’s retention', () => {
    const held = state({ connected: false, retainUntil: 60_000 });
    expect(friendStatus(held, 2_000)).toBe('last-known');
    expect(friendStatus(held, 60_000)).toBe('last-known');
    expect(friendStatus(held, 60_001)).toBe('hidden');
    expect(friendStatus(state({ connected: false }), 2_000)).toBe('hidden');
  });

  it('hides friends who stopped sharing or never sent a position', () => {
    expect(friendStatus(state({ sharing: false }), 2_000)).toBe('hidden');
    expect(friendStatus(state({ position: null }), 2_000)).toBe('hidden');
  });
});

describe('FriendStore', () => {
  it('applies events, ignores older positions and forgets on stop', () => {
    const store = new FriendStore();
    let changes = 0;
    store.onChange(() => changes++);
    store.setFriends([profile]);
    store.apply({ kind: 'presence', friendId: 'a', connected: true }, 5_000);
    store.apply(
      { kind: 'position', friendId: 'a', position: at(5_000, 5), retainUntil: 99_000 },
      5_100,
    );
    store.apply(
      { kind: 'position', friendId: 'a', position: at(4_000, 4), retainUntil: 99_000 },
      5_200,
    );
    store.apply({ kind: 'position', friendId: 'b', position: at(6_000), retainUntil: null }, 6_000);
    const [view] = store.view(6_000);
    expect(view).toMatchObject({ status: 'live', ageMs: 1_000, position: { point: [5, 0] } });

    store.apply({ kind: 'presence', friendId: 'a', connected: false }, 20_000);
    expect(store.view(30_000)[0]!.status).toBe('last-known');

    store.apply({ kind: 'stopped', friendId: 'a' }, 30_000);
    expect(store.view(30_000)[0]).toMatchObject({ status: 'hidden', position: null });
    expect(changes).toBe(5); // the older position and the unknown friend 'b' change nothing
    expect(store.stats).toEqual({ applied: 4, outdated: 1, stale: 0, expired: 0 });
  });

  it('rejects stale live messages but accepts held ones within retention', () => {
    const store = new FriendStore();
    store.setFriends([profile]);
    const position = at(1_000);
    store.apply({ kind: 'position', friendId: 'a', position, retainUntil: 50_000 }, 17_000);
    expect(store.stats.stale).toBe(1);
    store.apply(
      { kind: 'position', friendId: 'a', position, retainUntil: 10_000, held: true },
      17_000,
    );
    expect(store.stats.expired).toBe(1);
    store.apply(
      { kind: 'position', friendId: 'a', position, retainUntil: 50_000, held: true },
      17_000,
    );
    expect(store.view(17_000)[0]).toMatchObject({ status: 'last-known', position });
  });

  it('forgets friends that are removed', () => {
    const store = new FriendStore();
    store.setFriends([profile]);
    store.apply({ kind: 'position', friendId: 'a', position: at(5_000), retainUntil: null }, 5_000);
    store.setFriends([]);
    store.setFriends([profile]);
    expect(store.view(5_000)[0]!.position).toBeNull();
  });
});
