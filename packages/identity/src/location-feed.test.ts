import { base64url, generateIdentity, publicIdentity, type VenueFrame } from '@event-map/crypto';
import type {
  ClientMessage,
  EncryptedLocationEnvelope,
  EncryptedProfile,
  LocationKeyCertificate,
  ServerMessage,
  WebSocketLike,
} from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import { LocationFeed, type FeedEvent, type FeedFriend } from './location-feed.ts';
import { MemoryLocationKeyStore } from './location-keys.ts';
import type { LocationFix } from './location-sharing.ts';
import { MemoryReplayStore } from './replay.ts';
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
const FIX: LocationFix = {
  floorIndex: 2,
  xMm: 1_000,
  yMm: 2_000,
  accuracyCentimetres: 300,
  source: 0,
  approximate: false,
  outdated: false,
};
const ROUGH: LocationFix = { ...FIX, xMm: 12_500, yMm: 12_500, approximate: true };

class FakeSocket implements WebSocketLike {
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly sent: ClientMessage[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }
  close() {}
  deliver(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** One device with a feed, and the server's end of its connection. */
async function device(clock: { now: number }) {
  const identity = await generateIdentity();
  const events: FeedEvent[] = [];
  const uploads: LocationKeyCertificate[] = [];
  const server = { accepts: true, keysWanted: 0 };
  const rejections: string[] = [];
  const profiles: [string, EncryptedProfile][] = [];
  const sockets: FakeSocket[] = [];
  const keyStore = new MemoryLocationKeyStore();
  const replayStore = new MemoryReplayStore();
  const feed = () =>
    new LocationFeed({
      identity,
      keyStore,
      replayStore,
      frame: FRAME,
      uploadLocationKey: async (certificate) => {
        if (server.accepts) uploads.push(certificate);
        return { ok: server.accepts };
      },
      url: async () => 'wss://relay.invalid/ws',
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      onEvent: (event) => events.push(event),
      onKeysWanted: () => server.keysWanted++,
      onRejected: (code) => rejections.push(code),
      onProfile: (friendId, profile) => profiles.push([friendId, profile]),
      now: () => clock.now,
    });
  const state = { identity, events, uploads, server, sockets, keyStore, replayStore, feed: feed() };
  return {
    ...state,
    id: identity.identityId,
    rejections,
    profiles,
    restart: () => (state.feed = feed()),
    get feed() {
      return state.feed;
    },
    get socket() {
      return sockets.at(-1)!;
    },
    /** Connects, as the server would welcome it. */
    async connect() {
      state.feed.start();
      await settle();
      const socket = sockets.at(-1)!;
      socket.onopen?.({});
      socket.deliver({
        type: 'welcome',
        protocolVersion: 1,
        identityId: identity.identityId,
        heartbeatIntervalMs: 60_000,
        presenceTtlMs: 15_000,
      });
      await settle();
    },
    async pin(verified = true): Promise<PinnedFriend> {
      const bundle = await publicIdentity(identity);
      return {
        identityId: bundle.identityId,
        signingKey: base64url(bundle.signingKey),
        encryptionKey: base64url(bundle.encryptionKey),
        name: 'friend',
        verified,
        addedAt: T0,
      };
    },
    /** The envelopes of the last location message this device sent. */
    envelopes(): EncryptedLocationEnvelope[] {
      const last = sockets
        .at(-1)!
        .sent.filter((m) => m.type === 'location')
        .at(-1);
      return last?.type === 'location' ? last.envelopes : [];
    },
  };
}
type Device = Awaited<ReturnType<typeof device>>;

async function friendOf(them: Device, over: Partial<FeedFriend> = {}): Promise<FeedFriend> {
  return {
    pin: await them.pin(),
    permissions: { ...DEFAULT_PERMISSIONS },
    active: true,
    certificates: them.uploads.slice(-1),
    ...over,
  };
}

/** Two connected devices that verified each other and have each other's location key. */
async function pair() {
  const clock = { now: T0 };
  const [alice, bob] = await Promise.all([device(clock), device(clock)]);
  for (const d of [alice, bob]) {
    await d.connect();
    expect(await d.feed.uploadKey()).toBe('uploaded');
  }
  await alice.feed.setFriends([await friendOf(bob)]);
  await bob.feed.setFriends([await friendOf(alice)]);
  /** What the server does with Alice's last update: one envelope to Bob. */
  const relay = async (held = false) => {
    for (const envelope of alice.envelopes())
      bob.socket.deliver({ type: 'location', envelope, held });
    await settle();
  };
  const update = { precise: FIX, approximate: ROUGH, retainUntil: null };
  return { clock, alice, bob, relay, update };
}

describe('the position feed', () => {
  it("announces one session and delivers a friend's position, end to end", async () => {
    const { alice, bob, relay, update } = await pair();
    expect(alice.socket.sent[0]).toMatchObject({ type: 'hello' });
    expect(await alice.feed.send(update)).toEqual({ sent: 1, withoutKey: [] });
    const [envelope] = alice.envelopes();
    // The session the envelopes name is the one announced to the server.
    expect(envelope!.sessionId).toBe((alice.socket.sent[0] as { sessionId: string }).sessionId);
    expect(JSON.stringify(alice.socket.sent)).not.toContain('"xMm"');
    await relay();
    expect(bob.events).toEqual([
      {
        kind: 'position',
        friendId: alice.id,
        payload: { ...FIX, timestamp: T0, sequence: 1, sessionId: envelope!.sessionId },
        retainUntil: null,
        held: false,
      },
    ]);
    expect(bob.feed.stats).toMatchObject({ received: 1, refused: {} });
    expect(alice.feed.stats.sent).toBe(1);
    // Delivered twice: shown once.
    await relay();
    expect(bob.events).toHaveLength(1);
    expect(bob.feed.stats.refused).toEqual({ replayed: 1 });
  });

  it('survives a friend list that is not what the server should send', async () => {
    const { alice, bob, update } = await pair();
    for (const certificates of [null, 'keys', { length: 1 }, [null, 7, {}]]) {
      await alice.feed.setFriends([await friendOf(bob, { certificates: certificates as never })]);
    }
    // The key accepted before is still the one in use.
    expect(await alice.feed.send(update)).toEqual({ sent: 1, withoutKey: [] });
  });

  it('sends nothing while not connected', async () => {
    const clock = { now: T0 };
    const [alice, bob] = await Promise.all([device(clock), device(clock)]);
    await bob.feed.uploadKey();
    await alice.feed.setFriends([await friendOf(bob)]);
    expect(
      await alice.feed.send({ precise: FIX, approximate: ROUGH, retainUntil: null }),
    ).toBeNull();
    expect(alice.sockets).toHaveLength(0);
  });

  it('sends to and takes from active friends only', async () => {
    const { alice, bob, relay, update } = await pair();
    await alice.feed.send(update);
    // Bob's device no longer counts Alice as verified on both sides (or her key changed).
    await bob.feed.setFriends([await friendOf(alice, { active: false })]);
    await relay();
    bob.socket.deliver({ type: 'presence', identityId: alice.id, online: true });
    await settle();
    expect(bob.events).toEqual([]);
    expect(bob.feed.stats.refused).toEqual({ 'unknown-sender': 1 });
    // And Bob sends her nothing, whatever keys the server still hands out.
    expect(await bob.feed.send(update)).toEqual({ sent: 0, withoutKey: [] });
    expect(bob.envelopes()).toEqual([]);
    bob.socket.deliver({
      type: 'locationKey',
      identityId: alice.id,
      certificate: alice.uploads[0]!,
    });
    await settle();
    expect(await bob.feed.send(update)).toEqual({ sent: 0, withoutKey: [] });
  });

  it('passes on presence and "stopped sharing" for friends, and for no one else', async () => {
    const { clock, alice, bob, relay, update } = await pair();
    const stranger = crypto.randomUUID();
    bob.socket.deliver({ type: 'presence', identityId: alice.id, online: true });
    bob.socket.deliver({ type: 'presence', identityId: stranger, online: true });
    bob.socket.deliver({ type: 'sharingStopped', identityId: stranger });
    await settle();
    expect(bob.events).toEqual([{ kind: 'presence', friendId: alice.id, connected: true }]);

    // A stop that arrives right behind a position is handled after it, not before.
    await alice.feed.send({ ...update, retainUntil: T0 + HOUR });
    const [envelope] = alice.envelopes();
    bob.socket.deliver({ type: 'location', envelope: envelope!, held: false });
    bob.socket.deliver({ type: 'sharingStopped', identityId: alice.id });
    await settle();
    expect(bob.events.slice(1).map((e) => e.kind)).toEqual(['position', 'stopped']);
    // The server cannot bring the position back afterwards, as the held one either.
    clock.now += 60_000;
    await relay(true);
    expect(bob.events).toHaveLength(3);
  });

  it('uploads the location key once, again on request, and a new one after 12 hours', async () => {
    const clock = { now: T0 };
    const alice = await device(clock);
    alice.server.accepts = false;
    expect(await alice.feed.uploadKey()).toBe('failed');
    alice.server.accepts = true;
    expect(await alice.feed.uploadKey()).toBe('uploaded');
    expect(await alice.feed.uploadKey()).toBe('unchanged');
    expect(alice.uploads).toHaveLength(1);
    // After a reconnect the server may have lost it.
    expect(await alice.feed.uploadKey(true)).toBe('uploaded');
    expect(alice.uploads.map((c) => c.keyId)).toEqual([
      alice.uploads[0]!.keyId,
      alice.uploads[0]!.keyId,
    ]);
    clock.now += 12 * HOUR;
    expect(await alice.feed.uploadKey()).toBe('uploaded');
    expect(alice.uploads[2]!.keyId).not.toBe(alice.uploads[0]!.keyId);
    // The same key after a restart of the app: it is stored on the device.
    alice.restart();
    expect(await alice.feed.uploadKey()).toBe('uploaded');
    expect(alice.uploads[3]).toEqual(alice.uploads[2]);
  });

  it('asks for the friends again when one has no valid location key, and takes the key from the notice', async () => {
    const { clock, alice, bob, relay, update } = await pair();
    // Bob's key ran out; his device made the next one.
    clock.now += 13 * HOUR;
    expect(await alice.feed.send(update)).toEqual({ sent: 0, withoutKey: [bob.id] });
    expect(alice.server.keysWanted).toBe(1);
    expect(await bob.feed.uploadKey()).toBe('uploaded');
    // A certificate that Bob's pinned key did not sign changes nothing.
    const mallory = await device(clock);
    await mallory.feed.uploadKey();
    alice.socket.deliver({
      type: 'locationKey',
      identityId: bob.id,
      certificate: mallory.uploads[0]!,
    });
    await settle();
    expect((await alice.feed.send(update))!.sent).toBe(0);
    alice.socket.deliver({ type: 'locationKey', identityId: bob.id, certificate: bob.uploads[1]! });
    await settle();
    expect(await alice.feed.send(update)).toEqual({ sent: 1, withoutKey: [] });
    expect(alice.envelopes()[0]!.keyId).toBe(bob.uploads[1]!.keyId);
    await relay();
    expect(bob.events.map((e) => e.kind)).toEqual(['position']);
  });

  it('splits an update for many friends into messages the server takes', async () => {
    const clock = { now: T0 };
    const alice = await device(clock);
    await alice.connect();
    const others = await Promise.all(Array.from({ length: 70 }, () => device(clock)));
    const friends = [];
    for (const other of others) {
      await other.feed.uploadKey();
      friends.push(await friendOf(other));
    }
    await alice.feed.setFriends(friends);
    expect(await alice.feed.send({ precise: FIX, approximate: ROUGH, retainUntil: null })).toEqual({
      sent: 70,
      withoutKey: [],
    });
    const messages = alice.socket.sent.filter((m) => m.type === 'location');
    expect(messages.map((m) => (m.type === 'location' ? m.envelopes.length : 0))).toEqual([64, 6]);
  });

  it('keeps the replay state when the server stops listing a friend, and drops it when the user removes one', async () => {
    const { alice, bob, relay, update } = await pair();
    await alice.feed.send({ ...update, retainUntil: T0 + HOUR });
    await relay();
    expect(bob.events).toHaveLength(1);
    // The server claims the friendship ended, then brings it back and replays.
    await bob.feed.setFriends([await friendOf(alice, { active: false, certificates: [] })]);
    await bob.feed.setFriends([await friendOf(alice)]);
    bob.socket.deliver({ type: 'sharingStopped', identityId: alice.id });
    await relay(true);
    expect(bob.events.map((e) => e.kind)).toEqual(['position', 'stopped']);
    expect(bob.feed.stats.refused).toEqual({ replayed: 1 });
    // Written when the feed stops, for the next start of the app.
    await bob.feed.stop();
    expect((await bob.replayStore.all()).map(([id]) => id)).toEqual([alice.id]);
    // Bob removes Alice on his device: nothing about her is kept.
    await bob.feed.setFriends([]);
    expect(await bob.replayStore.all()).toEqual([]);
  });

  it('leaves no location key and no replay state behind when the identity is deleted', async () => {
    const { clock, alice, bob, relay, update } = await pair();
    await alice.feed.send(update);
    await relay();
    await bob.feed.flush();
    expect(await bob.replayStore.all()).toHaveLength(1);
    expect(await bob.keyStore.all()).toHaveLength(1);
    // Accepted, and not written yet.
    clock.now += 2_000;
    await alice.feed.send(update);
    await relay();
    await bob.feed.discard();
    await bob.feed.flush();
    expect(await bob.replayStore.all()).toEqual([]);
    expect(await bob.keyStore.all()).toEqual([]);
    expect(bob.feed.state).toBe('offline');
  });

  it('counts what the server refused to relay, and says so', async () => {
    const { alice } = await pair();
    alice.socket.deliver({ type: 'rejected', code: 'notSharing', sequence: null });
    alice.socket.deliver({ type: 'rejected', code: 'stale', sequence: 3 });
    alice.socket.deliver({ type: 'rejected', code: 'notSharing', sequence: 4 });
    await settle();
    expect(alice.feed.stats.rejected).toEqual({ notSharing: 2, stale: 1 });
    expect(alice.rejections).toEqual(['notSharing', 'stale', 'notSharing']);
  });
});

describe('a friend whose identity was revoked', () => {
  it('is sent nothing and nothing is accepted from, even if listed as active', async () => {
    const { alice, bob, relay, update } = await pair();
    const revoked = { ...(await bob.pin()), revoked: true };
    await alice.feed.setFriends([await friendOf(bob, { pin: revoked })]);
    expect(await alice.feed.send(update)).toMatchObject({ sent: 0 });
    expect(await alice.feed.sealProfile(bob.id, { version: 1, name: 'Ada', avatar: 0 })).toBeNull();
    // The other way: Bob marked Alice revoked, the server still relays her envelope.
    await alice.feed.setFriends([await friendOf(bob)]);
    await bob.feed.setFriends([
      await friendOf(alice, { pin: { ...(await alice.pin()), revoked: true } }),
    ]);
    expect(await alice.feed.send(update)).toMatchObject({ sent: 1 });
    await relay();
    expect(bob.events).toEqual([]);
    const sealed = await alice.feed.sealProfile(bob.id, { version: 1, name: 'Ada', avatar: 0 });
    expect(await bob.feed.openProfile(alice.id, sealed)).toEqual({
      ok: false,
      problem: 'unknown-sender',
    });
  });
});

describe('a change to the friend list while an update is sealed (C11)', () => {
  it('lets out only what the settings now allow', async () => {
    const { alice, bob, update } = await pair();
    const bobPin = await bob.pin();
    const sendWhile = async (
      afterwards: FeedFriend[],
      what: { precise: LocationFix; approximate: LocationFix; retainUntil: number | null } = update,
    ): Promise<number> => {
      await alice.feed.setFriends([await friendOf(bob)]);
      // Sealing awaits before anything goes out; the list changes meanwhile.
      const sending = alice.feed.send(what);
      const changing = alice.feed.setFriends(afterwards);
      const [result] = await Promise.all([sending, changing]);
      return result!.sent;
    };
    const changed = (over: Partial<FeedFriend['permissions']>) =>
      friendOf(bob, { permissions: { ...DEFAULT_PERMISSIONS, ...over } });

    expect(await sendWhile([await friendOf(bob)])).toBe(1);
    expect(await sendWhile([])).toBe(0);
    expect(await sendWhile([await friendOf(bob, { pin: { ...bobPin, revoked: true } })])).toBe(0);
    expect(await sendWhile([await friendOf(bob, { active: false })])).toBe(0);
    expect(await sendWhile([await changed({ shareMyLocation: false })])).toBe(0);
    expect(await sendWhile([await changed({ locationPrecision: 'approximate' })])).toBe(0);
    const retained = { ...update, retainUntil: T0 + HOUR };
    expect(await sendWhile([await changed({ shareOnlyWhileActive: true })], retained)).toBe(0);
    expect(await sendWhile([await changed({ shareOnlyWhileActive: true })])).toBe(1);
    const other = (await device({ now: T0 })).pin();
    expect(
      await sendWhile([await friendOf(bob, { pin: { ...(await other), identityId: bob.id } })]),
    ).toBe(0);
  });

  it('still sends an approximate position to a friend set to precise meanwhile', async () => {
    const { alice, bob, update } = await pair();
    const approximate = {
      permissions: { ...DEFAULT_PERMISSIONS, locationPrecision: 'approximate' as const },
    };
    await alice.feed.setFriends([await friendOf(bob, approximate)]);
    const sending = alice.feed.send(update);
    const changing = alice.feed.setFriends([await friendOf(bob)]);
    expect(await sending).toMatchObject({ sent: 1 });
    await changing;
    expect(alice.envelopes()).toHaveLength(1);
  });
});

describe('profiles between two devices', () => {
  const ADA = { version: 1, name: 'Ada', avatar: 3 };

  it('are sealed on one and open on the other', async () => {
    const { alice, bob } = await pair();
    const sealed = await alice.feed.sealProfile(bob.id, ADA);
    expect(sealed).toMatchObject({ profileVersion: 1, keyId: bob.uploads[0]!.keyId });
    expect(sealed!.ciphertext).toHaveLength(368);
    expect(JSON.stringify(sealed)).not.toContain('Ada');
    expect(await bob.feed.openProfile(alice.id, sealed)).toEqual({ ok: true, profile: ADA });
    // No name is a profile too: it takes the name back.
    const none = await alice.feed.sealProfile(bob.id, { version: 2, name: '', avatar: 0 });
    expect(none!.ciphertext).toHaveLength(368);
    expect(await bob.feed.openProfile(alice.id, none)).toEqual({
      ok: true,
      profile: { version: 2, name: '', avatar: 0 },
    });
  });

  it('are sealed only for a friend verified on both sides who has a location key', async () => {
    const { alice, bob } = await pair();
    const stranger = await device({ now: T0 });
    expect(await alice.feed.sealProfile(stranger.id, ADA)).toBeNull();
    await alice.feed.setFriends([await friendOf(bob, { active: false })]);
    expect(await alice.feed.sealProfile(bob.id, ADA)).toBeNull();
    await alice.feed.setFriends([await friendOf(bob, { pin: await bob.pin(false) })]);
    expect(await alice.feed.sealProfile(bob.id, ADA)).toBeNull();
    await alice.feed.setFriends([await friendOf(bob)]);
    expect(await alice.feed.sealProfile(bob.id, ADA)).not.toBeNull();
    // A friend whose key is not known (yet).
    const carol = await device({ now: T0 });
    await alice.feed.setFriends([await friendOf(carol, { certificates: [] })]);
    expect(await alice.feed.sealProfile(carol.id, ADA)).toBeNull();
  });

  it('count only when newer than the one kept', async () => {
    const { alice, bob } = await pair();
    const kept = { ...(await alice.pin()), profile: { version: 2, name: 'Ada', avatar: 0 } };
    await bob.feed.setFriends([await friendOf(alice, { pin: kept })]);
    const open = async (version: number) =>
      bob.feed.openProfile(alice.id, await alice.feed.sealProfile(bob.id, { ...ADA, version }));
    // The server hands out an older one, or the same again.
    expect(await open(1)).toEqual({ ok: false, problem: 'not-newer' });
    expect(await open(2)).toEqual({ ok: false, problem: 'not-newer' });
    expect(await open(3)).toMatchObject({ ok: true, profile: { version: 3 } });
  });

  it('are refused from anyone this user did not verify', async () => {
    const { alice, bob } = await pair();
    const sealed = await alice.feed.sealProfile(bob.id, ADA);
    await bob.feed.setFriends([await friendOf(alice, { pin: await alice.pin(false) })]);
    expect(await bob.feed.openProfile(alice.id, sealed)).toEqual({
      ok: false,
      problem: 'unknown-sender',
    });
    await bob.feed.setFriends([]);
    expect(await bob.feed.openProfile(alice.id, sealed)).toEqual({
      ok: false,
      problem: 'unknown-sender',
    });
  });

  it('are refused when the server changes what it hands out', async () => {
    const { clock, alice, bob } = await pair();
    const carol = await device(clock);
    await carol.connect();
    await carol.feed.uploadKey();
    await carol.feed.setFriends([await friendOf(alice), await friendOf(bob)]);
    await alice.feed.setFriends([await friendOf(bob), await friendOf(carol)]);
    await bob.feed.setFriends([await friendOf(alice), await friendOf(carol)]);
    const sealed = (await alice.feed.sealProfile(bob.id, ADA))!;
    const open = (encrypted: unknown, from = alice.id) => bob.feed.openProfile(from, encrypted);

    // Another version than the one that was sealed.
    expect(await open({ ...sealed, profileVersion: 9 })).toEqual({ ok: false, problem: 'decrypt' });
    // Carol's profile for Bob, handed out as Alice's.
    const carols = await carol.feed.sealProfile(bob.id, { version: 1, name: 'Carol', avatar: 0 });
    expect(await open(carols)).toEqual({ ok: false, problem: 'decrypt' });
    expect(await open(carols, carol.id)).toMatchObject({ ok: true, profile: { name: 'Carol' } });
    // Alice's profile for Carol, handed to Bob: sealed to a key he does not hold.
    const forCarol = await alice.feed.sealProfile(carol.id, ADA);
    expect(await open(forCarol)).toEqual({ ok: false, problem: 'unknown-key' });
    // The same with Bob's key ID written on it.
    expect(await open({ ...forCarol!, keyId: sealed.keyId })).toEqual({
      ok: false,
      problem: 'decrypt',
    });
    // Not a profile at all.
    const broken = [
      null,
      'profile',
      {},
      { ...sealed, ciphertext: sealed.ciphertext.slice(1) },
      { ...sealed, ciphertext: `${sealed.ciphertext}A` },
      { ...sealed, profileVersion: '1' },
      { ...sealed, keyId: 'key' },
      { ...sealed, name: 'Ada' },
    ];
    for (const encrypted of broken) {
      expect(await open(encrypted), JSON.stringify(encrypted)).toEqual({
        ok: false,
        problem: 'malformed',
      });
    }
    expect(await open(sealed)).toEqual({ ok: true, profile: ADA });
  });

  it('are passed on from the server only for friends pinned here', async () => {
    const { alice, bob } = await pair();
    const sealed = (await alice.feed.sealProfile(bob.id, ADA))!;
    bob.socket.deliver({ type: 'profile', identityId: alice.id, profile: sealed });
    bob.socket.deliver({
      type: 'profile',
      identityId: '00000000-0000-4000-8000-0000000000aa',
      profile: sealed,
    });
    await settle();
    expect(bob.profiles).toEqual([[alice.id, sealed]]);
  });
});
