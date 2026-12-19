import type { FriendInfo } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import { reconcile } from './friendship.ts';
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
