import {
  base64url,
  createRevocation,
  decodeRevocation,
  generateIdentity,
  lockSigningKey,
  publicIdentity,
  verifyRevocation,
  type IdentityKeys,
} from '@event-map/crypto';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from './friends-client.ts';
import type { FriendEntry } from './friendship.ts';
import {
  REVOCATION_CHECK_MS,
  RevocationWatch,
  forgottenRevokedPin,
  revocationCode,
  revokedPin,
} from './revocation.ts';
import type { PinnedFriend } from './store.ts';

/*
 * Revocation on the devices (docs/CRYPTOGRAPHY.md, "Revoking an identity"): the code the
 * owner saves, and how a friend's device checks what the server says.
 */

async function person() {
  const keys = await generateIdentity();
  const identity = await publicIdentity(keys);
  const pin: PinnedFriend = {
    identityId: identity.identityId,
    signingKey: base64url(identity.signingKey),
    encryptionKey: base64url(identity.encryptionKey),
    name: 'friend',
    verified: true,
    addedAt: 0,
    profile: { version: 2, name: 'Ada', avatar: 1 },
  };
  return { keys, identity, pin, notice: await noticeOf(keys) };
}
async function noticeOf(keys: IdentityKeys, identityId = keys.identityId) {
  return { identityId, signature: base64url((await createRevocation(keys)).signature) };
}
const unlisted = (pin: PinnedFriend): FriendEntry =>
  ({ identityId: pin.identityId, pin, server: null, status: 'ended' }) as FriendEntry;
const listed = (pin: PinnedFriend): FriendEntry =>
  ({ identityId: pin.identityId, pin, server: {}, status: 'verified' }) as FriendEntry;

function watching(answer: (ids: string[]) => unknown) {
  const state = { now: 1_000_000, asked: [] as string[][], marked: [] as string[], up: true };
  const watch = new RevocationWatch({
    ask: async (ids): Promise<ApiResult<unknown>> => {
      state.asked.push(ids);
      return state.up ? { ok: true, value: answer(ids) } : { ok: false, error: 'unreachable' };
    },
    mark: async (pin) => state.marked.push(pin.identityId),
    now: () => state.now,
  });
  return { state, watch };
}

describe('the revocation code', () => {
  it('is a certificate of this identity, made with a key that cannot be exported', async () => {
    const keys = await lockSigningKey(await generateIdentity());
    const certificate = await decodeRevocation(await revocationCode(keys));
    expect(certificate?.identity.identityId).toBe(keys.identityId);
    expect(await verifyRevocation(await publicIdentity(keys), certificate!.signature)).toBe(true);
  });
});

describe('a revoked pin', () => {
  it('keeps the mark and loses the profile', async () => {
    const { pin } = await person();
    expect(revokedPin(pin)).toEqual({ ...pin, profile: undefined, revoked: true });
    expect('profile' in revokedPin(pin)).toBe(false);
  });

  it('keeps only ID, keys and the mark when the user removes the friend', async () => {
    const { pin } = await person();
    const kept = forgottenRevokedPin({ ...revokedPin(pin), permissionsSynced: false });
    expect(kept).toEqual({
      identityId: pin.identityId,
      signingKey: pin.signingKey,
      encryptionKey: pin.encryptionKey,
      name: '',
      verified: false,
      addedAt: 0,
      revoked: true,
      hidden: true,
    });
  });
});

describe('RevocationWatch', () => {
  it('asks about pinned friends the server does not list, and marks those revoked', async () => {
    const [ada, ben, cleo, dora] = await Promise.all([person(), person(), person(), person()]);
    const { state, watch } = watching(() => ({ revoked: [ada.notice] }));
    const entries = [
      unlisted(ada.pin),
      unlisted(ben.pin),
      listed(cleo.pin),
      unlisted({ ...dora.pin, revoked: true }),
      { identityId: 'x', pin: null, server: {}, status: 'unknown' } as FriendEntry,
    ];
    expect(await watch.check(entries)).toEqual([ada.pin.identityId]);
    expect(state.asked).toEqual([[ada.pin.identityId, ben.pin.identityId]]);
    expect(state.marked).toEqual([ada.pin.identityId]);
  });

  it('believes only the signature of the key it pinned', async () => {
    const [ada, ben, eve] = await Promise.all([person(), person(), person()]);
    const forged = [
      // Signed by someone else, for Ada's ID.
      await noticeOf(eve.keys, ada.pin.identityId),
      // Ben's valid revocation, named as Ada's.
      { ...ben.notice, identityId: ada.pin.identityId },
      // Ada's signature over another purpose would be no better: not 64 bytes at all.
      { identityId: ada.pin.identityId, signature: 'A'.repeat(86) },
    ];
    for (const notice of forged) {
      const { state, watch } = watching(() => ({ revoked: [notice] }));
      expect(await watch.check([unlisted(ada.pin)])).toEqual([]);
      expect(state.marked).toEqual([]);
    }
    // A pin with another encryption key than the one that was revoked.
    const otherKey = { ...ada.pin, encryptionKey: ben.pin.encryptionKey };
    const { watch } = watching(() => ({ revoked: [ada.notice] }));
    expect(await watch.check([unlisted(otherKey)])).toEqual([]);
  });

  it('ignores answers about friends it did not ask about, and answers of another form', async () => {
    const [ada, ben] = await Promise.all([person(), person()]);
    // Ben is listed by the server, so he was not asked about.
    const stray = watching(() => ({ revoked: [ben.notice, ada.notice, ada.notice] }));
    expect(await stray.watch.check([unlisted(ada.pin), listed(ben.pin)])).toEqual([
      ada.pin.identityId,
    ]);
    expect(stray.state.marked).toEqual([ada.pin.identityId]);
    for (const answer of [
      null,
      [],
      { revoked: 'all' },
      { revoked: [ada.notice], more: 1 },
      { revoked: [{ ...ada.notice, signature: ada.notice.signature.slice(1) }] },
      { revoked: [{ ...ada.notice, reason: 'lost' }] },
    ]) {
      const { state, watch } = watching(() => answer);
      expect(await watch.check([unlisted(ada.pin)]), JSON.stringify(answer)).toEqual([]);
      expect(state.marked).toEqual([]);
    }
  });

  it('asks again after an hour, and at once after a request that failed', async () => {
    const ada = await person();
    let revoked: unknown[] = [];
    const { state, watch } = watching(() => ({ revoked }));
    const entries = [unlisted(ada.pin)];
    await watch.check(entries);
    await watch.check(entries);
    expect(state.asked).toHaveLength(1);
    // Deleted first, revoked later: found at the next question.
    revoked = [ada.notice];
    state.now += REVOCATION_CHECK_MS - 1;
    await watch.check(entries);
    expect(state.asked).toHaveLength(1);
    state.now += 1;
    expect(await watch.check(entries)).toEqual([ada.pin.identityId]);

    const down = watching(() => ({ revoked: [ada.notice] }));
    down.state.up = false;
    expect(await down.watch.check(entries)).toEqual([]);
    down.state.up = true;
    expect(await down.watch.check(entries)).toEqual([ada.pin.identityId]);
    expect(down.state.asked).toHaveLength(2);
  });

  it('asks about at most 64 friends at once, and runs one check at a time', async () => {
    const pins = Array.from({ length: 70 }, (_, i): PinnedFriend => {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      return {
        identityId: id,
        signingKey: '',
        encryptionKey: '',
        name: '',
        verified: true,
        addedAt: 0,
      };
    });
    const { state, watch } = watching(() => ({ revoked: [] }));
    const entries = pins.map(unlisted);
    await Promise.all([watch.check(entries), watch.check(entries)]);
    expect(state.asked.map((ids) => ids.length)).toEqual([64, 6]);
  });
});
