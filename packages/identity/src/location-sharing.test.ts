import {
  LOCATION_KEY_LIFETIME_MS,
  LOCATION_KEY_PERIOD_MS,
  base64url,
  fingerprint,
  generateIdentity,
  publicIdentity,
  sealLocation,
  type IdentityKeys,
  type LocationHeader,
  type VenueFrame,
} from '@event-map/crypto';
import type { EncryptedLocationEnvelope, FriendPermissions } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import {
  FriendLocationKeys,
  LOCATION_KEY_KEEP_MS,
  MemoryLocationKeyStore,
  OwnLocationKeys,
} from './location-keys.ts';
import {
  LocationReceiver,
  LocationSender,
  type LocationFix,
  type SharingFriend,
} from './location-sharing.ts';
import { MAX_SESSIONS, MemoryReplayStore, ReplayGuard, type ReplayFields } from './replay.ts';
import { DEFAULT_PERMISSIONS } from './sharing.ts';
import type { PinnedFriend } from './store.ts';

const T0 = Date.UTC(2026, 11, 27, 12);
const HOUR = 60 * 60 * 1000;
const FRAME: VenueFrame = {
  floors: 4,
  minXMm: -500_000,
  minYMm: -500_000,
  maxXMm: 500_000,
  maxYMm: 500_000,
};
const PRECISE: LocationFix = {
  floorIndex: 1,
  xMm: 12_345,
  yMm: -6_789,
  accuracyCentimetres: 300,
  source: 0,
  approximate: false,
  outdated: false,
};
const APPROXIMATE: LocationFix = {
  floorIndex: 1,
  xMm: 12_500,
  yMm: -12_500,
  accuracyCentimetres: 1_800,
  source: 0,
  approximate: true,
  outdated: false,
};

async function pin(identity: IdentityKeys, verified = true): Promise<PinnedFriend> {
  const bundle = await publicIdentity(identity);
  return {
    identityId: bundle.identityId,
    signingKey: base64url(bundle.signingKey),
    encryptionKey: base64url(bundle.encryptionKey),
    name: 'friend',
    verified,
    addedAt: T0,
  };
}

/** One device: its identity, its location keys, what it knows of its friends' keys. */
async function device() {
  const identity = await generateIdentity();
  const keyStore = new MemoryLocationKeyStore();
  const replayStore = new MemoryReplayStore();
  const friends = new Map<string, SharingFriend>();
  const own = new OwnLocationKeys(keyStore, identity);
  const friendKeys = new FriendLocationKeys();
  const replay = new ReplayGuard(replayStore);
  const receiver = () =>
    new LocationReceiver({
      identity,
      keys: own,
      replay,
      frame: FRAME,
      friend: (id) => friends.get(id) ?? null,
    });
  return {
    identity,
    keyStore,
    replayStore,
    friends,
    own,
    friendKeys,
    replay,
    receiver: receiver(),
    sender: new LocationSender({
      identity,
      sessionId: crypto.randomUUID(),
      keys: friendKeys,
    }),
  };
}
type Device = Awaited<ReturnType<typeof device>>;

/** `a` and `b` verified each other and know each other's current location key. */
async function befriend(
  a: Device,
  b: Device,
  now = T0,
  permissions: Partial<FriendPermissions> = {},
) {
  for (const [me, them] of [
    [a, b],
    [b, a],
  ] as const) {
    const friendPin = await pin(them.identity);
    me.friends.set(them.identity.identityId, {
      pin: friendPin,
      permissions: { ...DEFAULT_PERMISSIONS, ...(me === a ? permissions : {}) },
    });
    const certificate = await them.own.current(now);
    expect(await me.friendKeys.offer(await publicIdentity(them.identity), certificate, now)).toBe(
      'accepted',
    );
  }
}

const update = (from: Device, retainUntil: number | null = null) => ({
  friends: [...from.friends.values()],
  precise: PRECISE,
  approximate: APPROXIMATE,
  retainUntil,
});

async function send(from: Device, now: number, retainUntil: number | null = null) {
  const { envelopes } = await from.sender.seal(update(from, retainUntil), now);
  return envelopes;
}

describe('own location keys', () => {
  it('are made every 12 hours, stored before they are handed out, and kept for late envelopes', async () => {
    const { identity, keyStore, own } = await device();
    const first = await own.current(T0);
    expect(first.notAfter).toBe(T0 + LOCATION_KEY_LIFETIME_MS);
    expect((await keyStore.all()).map((key) => key.keyId)).toEqual([first.keyId]);
    // What is stored can go through IndexedDB on iOS: no `CryptoKey`, the private key a JWK.
    const stored = (await keyStore.all())[0]!;
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
    expect(typeof stored.jwk.d).toBe('string');

    expect(await own.current(T0 + LOCATION_KEY_PERIOD_MS - 1)).toEqual(first);
    const second = await own.current(T0 + LOCATION_KEY_PERIOD_MS);
    expect(second.keyId).not.toBe(first.keyId);
    expect(second.notAfter).toBe(T0 + LOCATION_KEY_PERIOD_MS + LOCATION_KEY_LIFETIME_MS);
    expect(await keyStore.all()).toHaveLength(2);

    // The old private key opens what was encrypted to it, until nothing can arrive for it.
    const end = first.notAfter + LOCATION_KEY_KEEP_MS;
    expect(await own.keyPair(first.keyId, end - 1)).not.toBeNull();
    // After a restart too.
    const restarted = new OwnLocationKeys(keyStore, identity);
    expect(await restarted.keyPair(first.keyId, end - 1)).not.toBeNull();
    // Not from memory either, once the time has come.
    expect(await restarted.keyPair(first.keyId, end)).toBeNull();
    expect(await own.keyPair(first.keyId, end)).toBeNull();
    expect(await new OwnLocationKeys(keyStore, identity).keyPair(first.keyId, end)).toBeNull();
    expect(await restarted.keyPair(crypto.randomUUID(), T0)).toBeNull();
    // Deleted from the device then, not only ignored.
    await own.current(end);
    expect((await keyStore.all()).some((key) => key.keyId === first.keyId)).toBe(false);
    expect(await own.keyPair(first.keyId, T0)).toBeNull();
  });

  it('are made once, however often they are asked for', async () => {
    const { keyStore, own } = await device();
    const certificates = await Promise.all([own.current(T0), own.current(T0), own.current(T0 + 5)]);
    expect(new Set(certificates.map((c) => c.keyId)).size).toBe(1);
    expect(await keyStore.all()).toHaveLength(1);
  });

  it('are replaced when the clock was set back behind their creation', async () => {
    const { own } = await device();
    const first = await own.current(T0);
    // Friends would refuse it: valid for longer than a certificate may be.
    const earlier = await own.current(T0 - HOUR);
    expect(earlier.keyId).not.toBe(first.keyId);
    expect(earlier.notAfter).toBe(T0 - HOUR + LOCATION_KEY_LIFETIME_MS);
  });
});

describe("friends' location keys", () => {
  it('count only when the pinned signing key signed them', async () => {
    const [alice, bob, mallory] = await Promise.all([device(), device(), device()]);
    const bobPublic = await publicIdentity(bob.identity);
    const keys = alice.friendKeys;
    const certificate = await bob.own.current(T0);
    expect(keys.current(bobPublic, T0)).toBeNull();

    // The server hands out Mallory's key as Bob's.
    const forged = await mallory.own.current(T0);
    expect(await keys.offer(bobPublic, forged, T0)).toBe('signature');
    expect(
      await keys.offer(bobPublic, { ...certificate, notAfter: certificate.notAfter + 1 }, T0),
    ).toBe('signature');
    expect(await keys.offer(bobPublic, { ...certificate, publicKey: '***' }, T0)).toBe('malformed');
    // Whatever a server may send in place of a certificate.
    for (const junk of [
      null,
      'certificate',
      {},
      { ...certificate, keyId: 7 },
      { ...certificate, keyId: 'not-a-uuid' },
      { ...certificate, notAfter: String(certificate.notAfter) },
      { ...certificate, signature: undefined },
    ]) {
      expect(await keys.offer(bobPublic, junk as never, T0), JSON.stringify(junk)).toBe(
        'malformed',
      );
    }
    expect(await keys.offer(bobPublic, certificate, certificate.notAfter)).toBe('expired');
    expect(await keys.offer(bobPublic, certificate, T0 - 6 * 60 * 1000)).toBe('too-long');
    expect(keys.current(bobPublic, T0)).toBeNull();

    expect(await keys.offer(bobPublic, certificate, T0)).toBe('accepted');
    expect(await keys.offer(bobPublic, certificate, T0)).toBe('known');
    expect(keys.current(bobPublic, T0)?.keyId).toBe(certificate.keyId);
    expect(keys.notAfter(bobPublic)).toBe(certificate.notAfter);
    // Not used a millisecond longer than it says.
    expect(keys.current(bobPublic, certificate.notAfter - 1)).not.toBeNull();
    expect(keys.current(bobPublic, certificate.notAfter)).toBeNull();
  });

  it('follow the newest: the one that ends last', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    const bobPublic = await publicIdentity(bob.identity);
    const first = await bob.own.current(T0);
    const later = T0 + LOCATION_KEY_PERIOD_MS;
    const second = await bob.own.current(later);
    expect(await alice.friendKeys.offer(bobPublic, second, later)).toBe('accepted');
    // The server handing out the older one again does not bring it back.
    expect(await alice.friendKeys.offer(bobPublic, first, later)).toBe('known');
    expect(alice.friendKeys.current(bobPublic, later)?.keyId).toBe(second.keyId);
    alice.friendKeys.forget(bobPublic.identityId);
    expect(alice.friendKeys.current(bobPublic, later)).toBeNull();
  });

  it('are dropped when the friend is pinned with another signing key', async () => {
    const [alice, bob, bobsNewDevice] = await Promise.all([device(), device(), device()]);
    const bobPublic = await publicIdentity(bob.identity);
    const certificate = await bob.own.current(T0);
    await alice.friendKeys.offer(bobPublic, certificate, T0);
    // Bob's key changed and Alice accepted the new one: the old key vouched for this
    // location key, the new one did not.
    const repinned = {
      ...(await publicIdentity(bobsNewDevice.identity)),
      identityId: bobPublic.identityId,
    };
    expect(alice.friendKeys.current(repinned, T0)).toBeNull();
    expect(alice.friendKeys.notAfter(repinned)).toBeNull();
    // Not there for the old pin either any more, and a later-ending old key does not block
    // the new one.
    await alice.friendKeys.offer(bobPublic, certificate, T0);
    const fresh = await new OwnLocationKeys(new MemoryLocationKeyStore(), {
      ...bobsNewDevice.identity,
      identityId: bobPublic.identityId,
    }).current(T0 - 1_000);
    expect(await alice.friendKeys.offer(repinned, fresh, T0)).toBe('accepted');
    expect(alice.friendKeys.current(repinned, T0)?.keyId).toBe(fresh.keyId);
    expect(alice.friendKeys.current(bobPublic, T0)).toBeNull();
  });
});

describe('replay protection', () => {
  const S1 = '11111111-1111-4111-8111-111111111111';
  const S2 = '22222222-2222-4222-8222-222222222222';
  const SENDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const fields = (over: Partial<ReplayFields> = {}): ReplayFields => ({
    sessionId: S1,
    sequence: 1,
    timestamp: T0,
    retainUntil: null,
    ...over,
  });
  const guard = async () => {
    const store = new MemoryReplayStore();
    const replay = new ReplayGuard(store);
    await replay.ready();
    return { store, replay };
  };

  it('takes live envelopes only within the freshness window', async () => {
    const { replay } = await guard();
    expect(replay.check(SENDER, fields(), T0 + 15_000)).toEqual({ ok: true, kind: 'live' });
    expect(replay.check(SENDER, fields(), T0 + 15_001)).toEqual({ ok: false, problem: 'expired' });
    expect(replay.check(SENDER, fields(), T0 - 5_000)).toEqual({ ok: true, kind: 'live' });
    expect(replay.check(SENDER, fields(), T0 - 5_001)).toEqual({ ok: false, problem: 'future' });
    // Checking records nothing.
    expect(replay.check(SENDER, fields(), T0)).toEqual({ ok: true, kind: 'live' });
  });

  it('needs a rising sequence within a session', async () => {
    const { replay } = await guard();
    replay.record(SENDER, fields({ sequence: 5 }));
    const at = (sequence: number) =>
      replay.check(SENDER, fields({ sequence, timestamp: T0 + 1 }), T0 + 1);
    expect(at(5)).toEqual({ ok: false, problem: 'replayed' });
    expect(at(4)).toEqual({ ok: false, problem: 'replayed' });
    expect(at(6)).toEqual({ ok: true, kind: 'live' });
    // A late envelope does not lower the mark.
    replay.record(SENDER, fields({ sequence: 9 }));
    replay.record(SENDER, fields({ sequence: 7 }));
    expect(at(8)).toEqual({ ok: false, problem: 'replayed' });
  });

  it('takes an unseen session at any sequence, unless it is older than what was accepted', async () => {
    const { replay } = await guard();
    replay.record(SENDER, fields({ sequence: 40, timestamp: T0 }));
    const other = (timestamp: number) =>
      replay.check(SENDER, fields({ sessionId: S2, sequence: 17, timestamp }), T0 + 1_000);
    expect(other(T0 + 500)).toEqual({ ok: true, kind: 'live' });
    // Up to 5 s older: clock corrections.
    expect(other(T0 - 5_000)).toEqual({ ok: true, kind: 'live' });
    expect(other(T0 - 5_001)).toEqual({ ok: false, problem: 'old-session' });
  });

  it('takes a held position only within the retention and newer than what was accepted', async () => {
    const { replay } = await guard();
    const now = T0 + HOUR;
    const held = (over: Partial<ReplayFields>) =>
      replay.check(SENDER, fields({ sessionId: S2, ...over }), now);
    expect(held({ retainUntil: now })).toEqual({ ok: true, kind: 'held' });
    expect(held({ retainUntil: now - 1 })).toEqual({ ok: false, problem: 'expired' });
    expect(held({ retainUntil: null })).toEqual({ ok: false, problem: 'expired' });
    replay.record(SENDER, fields({ timestamp: T0 + 1_000, sequence: 3 }));
    // Older than, or as old as, the newest accepted: the server replays.
    expect(held({ retainUntil: now, timestamp: T0 })).toEqual({ ok: false, problem: 'outdated' });
    expect(held({ retainUntil: now, timestamp: T0 + 1_000 })).toEqual({
      ok: false,
      problem: 'outdated',
    });
    expect(held({ retainUntil: now, timestamp: T0 + 1_001 })).toEqual({ ok: true, kind: 'held' });
  });

  it('takes the newest accepted envelope once more after a restart, until the sender stops', async () => {
    const { store, replay } = await guard();
    const newest = fields({ timestamp: T0 + 1_000, sequence: 3, retainUntil: T0 + 2 * HOUR });
    replay.record(SENDER, fields({ sequence: 2 }));
    replay.record(SENDER, newest);
    await replay.flush();
    const now = T0 + HOUR;
    // This run of the app has the position: a second copy is a replay.
    expect(replay.check(SENDER, newest, now)).toEqual({ ok: false, problem: 'outdated' });
    expect(replay.check(SENDER, newest, T0 + 2_000)).toEqual({ ok: false, problem: 'replayed' });

    // The app restarted and has no position to show; the server delivers what it holds.
    const restart = async () => {
      const next = new ReplayGuard(store);
      await next.ready();
      return next;
    };
    const restarted = await restart();
    expect(restarted.check(SENDER, newest, now)).toEqual({ ok: true, kind: 'held' });
    // Seconds after it was sent, it is still live.
    expect(restarted.check(SENDER, newest, T0 + 2_000)).toEqual({ ok: true, kind: 'live' });
    // Only that one envelope: not an older one, not another with its timestamp.
    expect(
      restarted.check(SENDER, fields({ sequence: 2, retainUntil: T0 + 2 * HOUR }), now),
    ).toEqual({ ok: false, problem: 'outdated' });
    expect(restarted.check(SENDER, { ...newest, sequence: 4 }, now)).toEqual({
      ok: false,
      problem: 'outdated',
    });
    expect(restarted.check(SENDER, { ...newest, sessionId: S2 }, now)).toEqual({
      ok: false,
      problem: 'outdated',
    });
    expect(restarted.check(SENDER, { ...newest, sequence: 2 }, T0 + 2_000)).toEqual({
      ok: false,
      problem: 'replayed',
    });
    // Not past the sender's retention.
    expect(restarted.check(SENDER, newest, T0 + 2 * HOUR + 1)).toEqual({
      ok: false,
      problem: 'expired',
    });
    // Once, not again and again.
    restarted.record(SENDER, newest);
    expect(restarted.check(SENDER, newest, now)).toEqual({ ok: false, problem: 'outdated' });
    expect(restarted.check(SENDER, newest, T0 + 2_000)).toEqual({ ok: false, problem: 'replayed' });

    // The sender stopped sharing: the position does not come back after the next restart.
    await restarted.stopped(SENDER);
    await restarted.flush();
    const afterStop = await restart();
    expect(afterStop.check(SENDER, newest, now)).toEqual({ ok: false, problem: 'outdated' });
    expect(afterStop.check(SENDER, newest, T0 + 2_000)).toEqual({ ok: false, problem: 'replayed' });
  });

  it('survives a restart once written', async () => {
    const { store, replay } = await guard();
    replay.record(SENDER, fields({ sequence: 5 }));
    const lost = new ReplayGuard(store);
    await lost.ready();
    expect(lost.check(SENDER, fields({ sequence: 4 }), T0).ok).toBe(true);
    await replay.flush();
    const restarted = new ReplayGuard(store);
    await restarted.ready();
    expect(restarted.check(SENDER, fields({ sequence: 4 }), T0)).toEqual({
      ok: false,
      problem: 'replayed',
    });
    expect(restarted.check(SENDER, fields({ sequence: 6 }), T0).ok).toBe(true);
    await replay.stopped(SENDER);
    await replay.flush();
    expect((await store.all())[0]![1].redeliver).toBe(false);
    await replay.forget(SENDER);
    expect(await store.all()).toEqual([]);
    expect(replay.check(SENDER, fields({ sequence: 4 }), T0).ok).toBe(true);
  });

  it('keeps a "stopped sharing" that comes before the stored state is read (C10)', async () => {
    const { store, replay } = await guard();
    const newest = fields({ sequence: 5 });
    replay.record(SENDER, newest);
    await replay.flush();
    const restarted = new ReplayGuard(store);
    // The first message after the start, before anything was checked.
    await restarted.stopped(SENDER);
    await restarted.ready();
    expect(restarted.check(SENDER, newest, T0 + 2_000)).toEqual({ ok: false, problem: 'replayed' });
  });

  it('remembers a limited number of sessions per sender', async () => {
    const { store, replay } = await guard();
    const session = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
    for (let n = 0; n <= MAX_SESSIONS; n++) {
      replay.record(SENDER, fields({ sessionId: session(n), timestamp: T0 + n }));
    }
    await replay.flush();
    const state = (await store.all())[0]![1];
    expect(state.sessions).toHaveLength(MAX_SESSIONS);
    expect(state.sessions[0]!.sessionId).toBe(session(1));
    // The newest sessions are the ones kept.
    const at = (n: number) =>
      replay.check(SENDER, fields({ sessionId: session(n), timestamp: T0 + 100 }), T0 + 100);
    expect(at(MAX_SESSIONS)).toEqual({ ok: false, problem: 'replayed' });
    expect(at(0).ok).toBe(true);
  });
});

describe('sending and receiving positions', () => {
  it('delivers a position from one verified friend to the other', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const [envelope] = await send(alice, T0 + 1_000, T0 + HOUR);
    expect(envelope).toMatchObject({
      protocolVersion: 1,
      senderId: alice.identity.identityId,
      recipientId: bob.identity.identityId,
      sequence: 1,
      timestamp: T0 + 1_000,
      retainUntil: T0 + HOUR,
      keyId: (await bob.own.current(T0)).keyId,
    });
    // The same length whatever the position, and nothing but ciphertext.
    expect(envelope!.ciphertext).toHaveLength(215);
    expect(Object.keys(envelope!).sort()).toEqual([
      'ciphertext',
      'keyId',
      'protocolVersion',
      'recipientId',
      'retainUntil',
      'senderId',
      'sequence',
      'sessionId',
      'timestamp',
    ]);
    const received = await bob.receiver.receive(envelope!, T0 + 1_500);
    expect(received).toEqual({
      ok: true,
      senderId: alice.identity.identityId,
      payload: { ...PRECISE, timestamp: T0 + 1_000, sequence: 1, sessionId: envelope!.sessionId },
      retainUntil: T0 + HOUR,
      held: false,
    });
  });

  it('sends only to verified friends this device shares with, who have a valid key', async () => {
    const [alice, bob, carol, dave, erin] = await Promise.all([
      device(),
      device(),
      device(),
      device(),
      device(),
    ]);
    await befriend(alice, bob);
    await befriend(alice, carol);
    await befriend(alice, dave);
    await befriend(alice, erin);
    const id = (d: Device) => d.identity.identityId;
    // Carol's key was not compared yet; Alice does not share with Dave; Erin's key ran out.
    alice.friends.get(id(carol))!.pin.verified = false;
    alice.friends.get(id(dave))!.permissions.shareMyLocation = false;
    const later = T0 + LOCATION_KEY_LIFETIME_MS;
    const bobsNext = await bob.own.current(later);
    await alice.friendKeys.offer(await publicIdentity(bob.identity), bobsNext, later);
    const sealed = await alice.sender.seal(update(alice), later);
    expect(sealed.envelopes.map((e) => e.recipientId)).toEqual([id(bob)]);
    expect(sealed.envelopes[0]!.keyId).toBe(bobsNext.keyId);
    expect(sealed.withoutKey).toEqual([id(erin)]);
  });

  it('never sends itself an envelope', async () => {
    const alice = await device();
    alice.friends.set(alice.identity.identityId, {
      pin: await pin(alice.identity),
      permissions: { ...DEFAULT_PERMISSIONS },
    });
    const own = await alice.own.current(T0);
    await alice.friendKeys.offer(await publicIdentity(alice.identity), own, T0);
    expect(await alice.sender.seal(update(alice), T0)).toEqual({ envelopes: [], withoutKey: [] });
  });

  it('applies the precision and "only while active" per friend', async () => {
    const [alice, bob, carol] = await Promise.all([device(), device(), device()]);
    await befriend(alice, bob);
    await befriend(alice, carol);
    Object.assign(alice.friends.get(carol.identity.identityId)!.permissions, {
      locationPrecision: 'approximate',
      shareOnlyWhileActive: true,
    } satisfies Partial<FriendPermissions>);
    const envelopes = await send(alice, T0, T0 + HOUR);
    const [toBob, toCarol] = [bob, carol].map((d) =>
      envelopes.find((e) => e.recipientId === d.identity.identityId)!,
    );
    expect(toBob!.retainUntil).toBe(T0 + HOUR);
    expect(toCarol!.retainUntil).toBeNull();
    const atBob = await bob.receiver.receive(toBob!, T0);
    const atCarol = await carol.receiver.receive(toCarol!, T0);
    expect(atBob.ok && atBob.payload).toMatchObject(PRECISE);
    expect(atCarol.ok && atCarol.payload).toMatchObject(APPROXIMATE);
    // Told so even if the caller passed a position that does not say it.
    const unmarked = await alice.sender.seal(
      { ...update(alice), approximate: { ...APPROXIMATE, approximate: false } },
      T0 + 1,
    );
    const again = await carol.receiver.receive(
      unmarked.envelopes.find((e) => e.recipientId === carol.identity.identityId)!,
      T0 + 1,
    );
    expect(again.ok && again.payload.approximate).toBe(true);
  });

  it('counts sequences per friend, so that none learns how many others there are', async () => {
    const [alice, bob, carol] = await Promise.all([device(), device(), device()]);
    await befriend(alice, bob);
    const sequences = async (now: number) =>
      Object.fromEntries((await send(alice, now)).map((e) => [e.recipientId, e.sequence]));
    const [b, c] = [bob.identity.identityId, carol.identity.identityId];
    expect(await sequences(T0)).toEqual({ [b]: 1 });
    expect(await sequences(T0 + 1)).toEqual({ [b]: 2 });
    await befriend(alice, carol);
    expect(await sequences(T0 + 2)).toEqual({ [b]: 3, [c]: 1 });
    expect(await sequences(T0 + 3)).toEqual({ [b]: 4, [c]: 2 });
  });

  it('accepts nothing that is not from a verified friend, for this device, to a key it holds', async () => {
    const [alice, bob, carol] = await Promise.all([device(), device(), device()]);
    await befriend(alice, bob);
    await befriend(alice, carol);
    const envelopes = await send(alice, T0);
    const toBob = envelopes.find((e) => e.recipientId === bob.identity.identityId)!;
    const toCarol = envelopes.find((e) => e.recipientId === carol.identity.identityId)!;
    const problem = async (d: Device, envelope: EncryptedLocationEnvelope, now = T0) => {
      const result = await d.receiver.receive(envelope, now);
      return result.ok ? 'accepted' : result.problem;
    };

    expect(await problem(bob, { ...toBob, protocolVersion: 2 })).toBe('version');
    expect(await problem(bob, toCarol)).toBe('not-for-me');
    // The server readdresses Carol's envelope to Bob.
    expect(await problem(bob, { ...toCarol, recipientId: toBob.recipientId })).toBe('unknown-key');
    expect(
      await problem(bob, { ...toCarol, recipientId: toBob.recipientId, keyId: toBob.keyId }),
    ).toBe('decrypt');
    expect(await problem(bob, { ...toBob, keyId: crypto.randomUUID() })).toBe('unknown-key');
    expect(await problem(bob, { ...toBob, ciphertext: '!' })).toBe('malformed');
    expect(await problem(bob, { ...toBob, retainUntil: 0 })).toBe('malformed');
    expect(await problem(bob, { ...toBob, ciphertext: toBob.ciphertext.slice(4) })).toBe('length');
    // Every field in the clear is bound.
    for (const changed of [
      { retainUntil: T0 + HOUR },
      { timestamp: T0 + 1 },
      { sequence: 2 },
      { sessionId: crypto.randomUUID() },
    ]) {
      expect(await problem(bob, { ...toBob, ...changed }), JSON.stringify(changed)).toBe('decrypt');
    }
    // From someone Bob does not know, did not verify, or chose not to see.
    const alicePin = bob.friends.get(alice.identity.identityId)!;
    bob.friends.delete(alice.identity.identityId);
    expect(await problem(bob, toBob)).toBe('unknown-sender');
    bob.friends.set(alice.identity.identityId, {
      ...alicePin,
      pin: { ...alicePin.pin, verified: false },
    });
    expect(await problem(bob, toBob)).toBe('unknown-sender');
    bob.friends.set(alice.identity.identityId, {
      ...alicePin,
      permissions: { ...alicePin.permissions, allowViewingTheirLocation: false },
    });
    expect(await problem(bob, toBob)).toBe('unknown-sender');
    // A pin with other keys than the ones that signed (the server swapped the identity).
    bob.friends.set(alice.identity.identityId, {
      ...alicePin,
      pin: { ...(await pin(carol.identity)), identityId: alice.identity.identityId },
    });
    expect(await problem(bob, toBob)).toBe('decrypt');

    // None of this counted: the envelope itself is still accepted, once.
    bob.friends.set(alice.identity.identityId, alicePin);
    expect(await problem(bob, toBob)).toBe('accepted');
    expect(await problem(bob, toBob)).toBe('replayed');
  });

  it("accepts no position that another friend sealed in the sender's name", async () => {
    const [alice, bob, carol] = await Promise.all([device(), device(), device()]);
    await befriend(alice, bob);
    await befriend(carol, bob);
    // Carol knows Bob's location key, as every friend of his does.
    const key = carol.friendKeys.current(await publicIdentity(bob.identity), T0)!;
    const header: LocationHeader = {
      protocolVersion: 1,
      senderId: alice.identity.identityId,
      recipientId: bob.identity.identityId,
      sessionId: crypto.randomUUID(),
      sequence: 1,
      timestamp: T0,
      retainUntil: null,
      keyId: key.keyId,
      senderFingerprint: await fingerprint(await publicIdentity(alice.identity)),
      recipientFingerprint: await fingerprint(await publicIdentity(bob.identity)),
    };
    const payload = { ...PRECISE, timestamp: T0, sequence: 1, sessionId: header.sessionId };
    const ciphertext = await sealLocation(carol.identity, header, payload, key.key);
    const { senderFingerprint: _s, recipientFingerprint: _r, ...clear } = header;
    const forged = { ...clear, ciphertext: base64url(ciphertext) };
    expect(await bob.receiver.receive(forged, T0)).toEqual({ ok: false, problem: 'signature' });
    // As herself, Carol is welcome.
    const honest = { ...forged, senderId: carol.identity.identityId };
    const honestHeader = {
      ...header,
      senderId: carol.identity.identityId,
      senderFingerprint: await fingerprint(await publicIdentity(carol.identity)),
    };
    honest.ciphertext = base64url(
      await sealLocation(carol.identity, honestHeader, payload, key.key),
    );
    expect((await bob.receiver.receive(honest, T0)).ok).toBe(true);
  });

  it('refuses positions outside the venue', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const far = async (fix: Partial<LocationFix>, now: number) => {
      const sealed = await alice.sender.seal(
        { ...update(alice), precise: { ...PRECISE, ...fix } },
        now,
      );
      const result = await bob.receiver.receive(sealed.envelopes[0]!, now);
      return result.ok ? 'accepted' : result.problem;
    };
    expect(await far({ floorIndex: 4 }, T0)).toBe('out-of-venue');
    expect(await far({ xMm: 500_001 }, T0 + 1)).toBe('out-of-venue');
    // Refused positions do not use up their sequence numbers.
    expect(await far({}, T0 + 2)).toBe('accepted');
  });

  it('does not let a refused envelope disturb the replay rule', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const [first] = await send(alice, T0);
    const [second] = await send(alice, T0 + 1_000);
    // The server claims a high sequence for garbage, to shut the real session out.
    const garbage = { ...first!, sequence: 1_000, timestamp: T0 + 500 };
    expect(await bob.receiver.receive(garbage, T0 + 500)).toEqual({
      ok: false,
      problem: 'decrypt',
    });
    expect((await bob.receiver.receive(second!, T0 + 1_000)).ok).toBe(true);
    // Late, and now behind its session: gone.
    expect(await bob.receiver.receive(first!, T0 + 1_000)).toEqual({
      ok: false,
      problem: 'replayed',
    });
  });

  it('accepts nothing from a friend removed, revoked or hidden while it was checked (C11)', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const [envelope] = await send(alice, T0);
    const friend = bob.friends.get(alice.identity.identityId)!;
    const afterwards: (SharingFriend | null)[] = [
      null,
      { ...friend, pin: { ...friend.pin, revoked: true } },
      { ...friend, permissions: { ...friend.permissions, allowViewingTheirLocation: false } },
      { ...friend, pin: await pin(bob.identity) },
      friend,
    ];
    const results = [];
    for (const later of afterwards) {
      // The receiver asks once at step 2, and again after the checks that await.
      let asked = 0;
      const receiver = new LocationReceiver({
        identity: bob.identity,
        keys: bob.own,
        replay: new ReplayGuard(new MemoryReplayStore()),
        frame: FRAME,
        friend: () => (asked++ === 0 ? friend : later),
      });
      const result = await receiver.receive(envelope!, T0);
      expect(asked).toBe(2);
      results.push(result.ok ? 'accepted' : result.problem);
    }
    expect(results).toEqual([
      'unknown-sender',
      'unknown-sender',
      'unknown-sender',
      'unknown-sender',
      'accepted',
    ]);
  });

  it('accepts an envelope once, even when it arrives twice at the same moment', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const [envelope] = await send(alice, T0);
    const results = await Promise.all([
      bob.receiver.receive(envelope!, T0),
      bob.receiver.receive(envelope!, T0),
      bob.receiver.receive(envelope!, T0),
    ]);
    expect(results.map((r) => (r.ok ? 'accepted' : r.problem))).toEqual([
      'accepted',
      'replayed',
      'replayed',
    ]);
  });

  it('shows a held position within the retention, also again after a restart', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const [live] = await send(alice, T0, T0 + HOUR);
    const [last] = await send(alice, T0 + 2_000, T0 + HOUR);
    const [unretained] = await send(alice, T0 + 4_000, null);
    expect((await bob.receiver.receive(live!, T0)).ok).toBe(true);

    // Bob was away for the second one; the server held it.
    const later = T0 + 30 * 60 * 1000;
    expect(await bob.receiver.receive(last!, later)).toMatchObject({ ok: true, held: true });
    // The server may not bring back an older one, nor one the sender did not want kept.
    expect(await bob.receiver.receive(live!, later)).toEqual({ ok: false, problem: 'outdated' });
    expect(await bob.receiver.receive(unretained!, later)).toEqual({
      ok: false,
      problem: 'expired',
    });

    // The app restarts: positions are gone, the replay state is not.
    await bob.replay.flush();
    const restart = () => {
      const replay = new ReplayGuard(bob.replayStore);
      const receiver = new LocationReceiver({
        identity: bob.identity,
        keys: new OwnLocationKeys(bob.keyStore, bob.identity),
        replay,
        frame: FRAME,
        friend: (id) => bob.friends.get(id) ?? null,
      });
      return { replay, receiver };
    };
    const restarted = restart();
    expect(await restarted.receiver.receive(live!, later + 1_000)).toEqual({
      ok: false,
      problem: 'outdated',
    });
    expect(await restarted.receiver.receive(last!, later + 1_000)).toMatchObject({
      ok: true,
      held: true,
    });
    // Once: the app has it now.
    expect(await restarted.receiver.receive(last!, later + 2_000)).toEqual({
      ok: false,
      problem: 'outdated',
    });
    // Past the sender's retention it is gone for good.
    expect(await restart().receiver.receive(last!, T0 + HOUR + 1)).toEqual({
      ok: false,
      problem: 'expired',
    });
    // And once Alice stopped sharing, the server cannot bring it back.
    await restarted.replay.stopped(alice.identity.identityId);
    await restarted.replay.flush();
    expect(await restart().receiver.receive(last!, later + 3_000)).toEqual({
      ok: false,
      problem: 'outdated',
    });
  });

  it('keeps working across a key rotation', async () => {
    const [alice, bob] = await Promise.all([device(), device()]);
    await befriend(alice, bob);
    const first = await bob.own.current(T0);
    // Bob's device makes its next key; Alice has not heard of it yet.
    const rotation = T0 + LOCATION_KEY_PERIOD_MS;
    const second = await bob.own.current(rotation);
    const [toOld] = await send(alice, rotation + 1_000);
    expect(toOld!.keyId).toBe(first.keyId);
    expect((await bob.receiver.receive(toOld!, rotation + 1_000)).ok).toBe(true);
    // The old key runs out an hour later: without the new certificate nothing is sent.
    const sealed = await alice.sender.seal(update(alice), first.notAfter);
    expect(sealed).toEqual({ envelopes: [], withoutKey: [bob.identity.identityId] });
    expect(
      await alice.friendKeys.offer(await publicIdentity(bob.identity), second, first.notAfter),
    ).toBe('accepted');
    const [toNew] = await send(alice, first.notAfter);
    expect(toNew!.keyId).toBe(second.keyId);
    expect((await bob.receiver.receive(toNew!, first.notAfter)).ok).toBe(true);
  });
});
