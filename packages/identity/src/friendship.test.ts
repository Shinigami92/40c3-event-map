import type { FriendInfo } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FRIEND_NAME, reconcile } from './friendship.ts';
import type { PinnedFriend } from './store.ts';

const pin = (id: string, verified: boolean, addedAt = 0): PinnedFriend => ({
  identityId: id,
  signingKey: `sign-${id}`,
  encryptionKey: `enc-${id}`,
  name: id,
  verified,
  addedAt,
});
const server = (id: string, verifiedByThem: boolean, signingKey = `sign-${id}`): FriendInfo => ({
  identity: { identityId: id, signingKey, encryptionKey: `enc-${id}` },
  verifiedByMe: false,
  verifiedByThem,
  locationKeys: [],
  profile: null,
  myProfileVersion: null,
  permissions: {
    shareMyLocation: true,
    allowViewingTheirLocation: true,
    shareOnlyWhileActive: false,
    locationPrecision: 'precise',
  },
});

describe('reconcile', () => {
  it('trusts pinned keys, not the server', () => {
    const now = 60 * 60 * 1000;
    const entries = reconcile(
      [
        server('anna', true),
        server('ben', false),
        server('cleo', true),
        server('dora', true, 'other-key'),
        server('emil', true),
      ],
      [
        pin('anna', true),
        pin('ben', true),
        pin('cleo', false),
        pin('dora', true),
        pin('fritz', true, now - 60_000),
        pin('gus', true, 0),
      ],
      now,
    );
    const status = Object.fromEntries(entries.map((e) => [e.identityId, e.status]));
    expect(status).toEqual({
      anna: 'verified',
      ben: 'awaiting-their-check',
      cleo: 'unverified',
      dora: 'key-changed',
      emil: 'unknown',
      fritz: 'pending',
      gus: 'ended',
    });
  });
});

describe('names in the friend list', () => {
  const named = (id: string, name: string, display?: string, avatar = 0): PinnedFriend => ({
    ...pin(id, true),
    name,
    ...(display === undefined ? {} : { profile: { version: 1, name: display, avatar } }),
  });
  const list = (pins: PinnedFriend[]) =>
    Object.fromEntries(
      reconcile(
        pins.map((p) => server(p.identityId, true)),
        pins,
        0,
      ).map((entry) => [entry.identityId, entry]),
    );

  it("puts the user's own name for a friend first, then the friend's display name", () => {
    const entries = list([
      named('a', 'Anna from work', 'Ann', 4),
      named('b', DEFAULT_FRIEND_NAME, 'Ben', 2),
      named('c', DEFAULT_FRIEND_NAME),
      // A profile that takes the name back.
      named('d', DEFAULT_FRIEND_NAME, ''),
    ]);
    expect(entries['a']).toMatchObject({ name: 'Anna from work', displayName: 'Ann', avatar: 4 });
    expect(entries['b']).toMatchObject({ name: 'Ben', displayName: 'Ben', avatar: 2 });
    expect(entries['c']).toMatchObject({ name: 'Friend', displayName: null, avatar: 0 });
    expect(entries['d']).toMatchObject({ name: 'Friend', displayName: null });
    expect(Object.values(entries).some((entry) => entry.sharedName)).toBe(false);
  });

  it("warns when a friend's display name is another friend's name too", () => {
    const shared = (pins: PinnedFriend[]) =>
      Object.values(list(pins))
        .filter((entry) => entry.sharedName)
        .map((entry) => entry.identityId)
        .sort();
    // Two display names, written differently.
    expect(
      shared([named('a', 'x', 'Ada'), named('b', 'y', 'ADA '.trim()), named('c', 'z')]),
    ).toEqual(['a', 'b']);
    expect(shared([named('a', 'x', 'Ada'), named('b', 'y', 'a d a')])).toEqual(['a', 'b']);
    // A display name that is the name the user gave someone else.
    expect(shared([named('a', 'Ada'), named('b', 'y', 'ada')])).toEqual(['a', 'b']);
    // The user's own names for two friends are the user's business.
    expect(shared([named('a', 'Ada'), named('b', 'Ada')])).toEqual([]);
    // A friend whose display name is the name the user gave them.
    expect(shared([named('a', 'Ada', 'Ada'), named('b', 'Ben', 'Ben')])).toEqual([]);
    // "Friend" is no name the user gave.
    expect(shared([named('a', DEFAULT_FRIEND_NAME), named('b', 'y', 'Friend')])).toEqual([]);
    // Nobody is warned about a name taken back.
    expect(shared([named('a', 'x', ''), named('b', 'y', '')])).toEqual([]);
  });
});

describe('a revoked friend', () => {
  it('stays revoked whatever the server lists', () => {
    const revoked = { ...pin('anna', true), revoked: true };
    const status = (infos: FriendInfo[]) => reconcile(infos, [revoked], 0)[0]!.status;
    expect(status([])).toBe('revoked');
    expect(status([server('anna', true)])).toBe('revoked');
    expect(status([server('anna', true, 'other-key')])).toBe('revoked');
  });

  it('is not shown once the user removed it, even if the server lists its ID', () => {
    const hidden = { ...pin('anna', false), revoked: true, hidden: true };
    expect(reconcile([], [hidden, pin('ben', true)], 0).map((e) => e.identityId)).toEqual(['ben']);
    expect(reconcile([server('anna', true)], [hidden], 0)).toEqual([]);
  });
});
