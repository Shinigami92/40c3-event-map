import type { IdentityKeys, LocationPayload, VenueFrame } from '@event-map/crypto';
import {
  RelayClient,
  type EncryptedProfile,
  type LocationKeyCertificate,
  type RejectCode,
  type RelayState,
  type ServerMessage,
  type WebSocketLike,
} from '@event-map/protocol';
import { FriendLocationKeys, OwnLocationKeys, type LocationKeyStore } from './location-keys.ts';
import {
  LocationReceiver,
  LocationSender,
  verifiedIdentity,
  type LocationFix,
  type ReceiveProblem,
  type SharingFriend,
} from './location-sharing.ts';
import {
  openFriendProfile,
  sealOwnProfile,
  type OpenedProfile,
  type OwnProfile,
} from './profile-sharing.ts';
import { ReplayGuard, type ReplayStore } from './replay.ts';

/*
 * This device's side of the position feed (SPEC.md §12, §13): the WebSocket session with
 * the server, the own location keys, and the envelopes in both directions. What the server
 * delivers counts only after the checks in `LocationReceiver`; what it reports about
 * friends (presence, "stopped sharing") is passed on for friends this user verified.
 */

/** How many envelopes go into one message (the server takes this many). */
export const MAX_ENVELOPES_PER_MESSAGE = 64;

/** A friend pinned on this device. */
export interface FeedFriend extends SharingFriend {
  /**
   * Both sides compared the safety number and the server reports the pinned keys. Nothing
   * is sent to, and nothing is taken from, a friend for whom this is false.
   */
  active: boolean;
  /** The location-key certificates the server hands out for this friend. */
  certificates: readonly LocationKeyCertificate[];
}

/** What the feed delivers, after all checks. */
export type FeedEvent =
  | {
      kind: 'position';
      friendId: string;
      /** What the friend's device claims: nothing here says that it is true. */
      payload: LocationPayload;
      retainUntil: number | null;
      held: boolean;
    }
  | { kind: 'presence'; friendId: string; connected: boolean }
  | { kind: 'stopped'; friendId: string };

/** Counters for diagnostics. They hold no positions and no identities. */
export interface FeedStats {
  sent: number;
  received: number;
  /** Envelopes this device refused, by reason. */
  refused: Partial<Record<ReceiveProblem, number>>;
  /** What the server refused to relay, by its code. */
  rejected: Partial<Record<RejectCode, number>>;
}

export interface LocationFeedOptions {
  identity: IdentityKeys;
  /** Uploads this device's location-key certificate (`FriendsClient.uploadLocationKey`). */
  uploadLocationKey: (certificate: LocationKeyCertificate) => Promise<{ ok: boolean }>;
  keyStore: LocationKeyStore;
  replayStore: ReplayStore;
  /** The floors and the area a friend's position must lie in. */
  frame: VenueFrame;
  /** The WebSocket URL for the next connection attempt (it may sign in first). */
  url: () => Promise<string>;
  createSocket: (url: string) => WebSocketLike;
  onEvent: (event: FeedEvent) => void;
  onState?: (state: RelayState) => void;
  /** A friend this device shares with has no valid location key: load the friends again. */
  onKeysWanted?: () => void;
  /** The server refused something this device sent. */
  onRejected?: (code: RejectCode) => void;
  /** The server passed on a profile of a friend pinned here: open it with `openProfile`. */
  onProfile?: (friendId: string, profile: EncryptedProfile) => void;
  now?: () => number;
  random?: () => number;
}

export class LocationFeed {
  readonly stats: FeedStats = { sent: 0, received: 0, refused: {}, rejected: {} };
  readonly #options: LocationFeedOptions;
  readonly #now: () => number;
  readonly #relay: RelayClient;
  readonly #own: OwnLocationKeys;
  readonly #friendKeys = new FriendLocationKeys();
  readonly #replay: ReplayGuard;
  readonly #receiver: LocationReceiver;
  readonly #sender: LocationSender;
  #friends = new Map<string, FeedFriend>();
  /** The key the server has, as far as this session knows. */
  #uploaded: string | null = null;
  /** Server messages are handled in the order they arrived. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: LocationFeedOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    const sessionId = crypto.randomUUID();
    this.#own = new OwnLocationKeys(options.keyStore, options.identity);
    this.#replay = new ReplayGuard(options.replayStore);
    this.#receiver = new LocationReceiver({
      identity: options.identity,
      keys: this.#own,
      replay: this.#replay,
      frame: options.frame,
      friend: (identityId) => this.#active(identityId),
    });
    this.#sender = new LocationSender({
      identity: options.identity,
      sessionId,
      keys: this.#friendKeys,
    });
    this.#relay = new RelayClient({
      url: options.url,
      createSocket: options.createSocket,
      sessionId,
      onMessage: (message) => {
        this.#queue = this.#queue.then(() => this.#handle(message)).catch(() => undefined);
      },
      ...(options.onState ? { onState: options.onState } : {}),
      ...(options.random ? { random: options.random } : {}),
    });
  }

  get state(): RelayState {
    return this.#relay.state;
  }

  #active(identityId: string): FeedFriend | null {
    const friend = this.#friends.get(identityId);
    return friend?.active ? friend : null;
  }

  /**
   * The friends pinned on this device, with this device's settings. A friend who is no
   * longer listed was removed here, by the user: only then is the replay state forgotten.
   * A friend the server stops reporting stays listed (as not active), so the server cannot
   * make this device forget what it has already accepted.
   */
  async setFriends(friends: readonly FeedFriend[]): Promise<void> {
    const next = new Map<string, FeedFriend>();
    for (const friend of friends) next.set(friend.pin.identityId, friend);
    const removed = [...this.#friends.keys()].filter((id) => !next.has(id));
    this.#friends = next;
    const now = this.#now();
    for (const friend of next.values()) {
      const identity = friend.active ? verifiedIdentity(friend.pin) : null;
      if (!identity) continue;
      // From the server's friend list, whatever the type says.
      const certificates: readonly LocationKeyCertificate[] = Array.isArray(friend.certificates)
        ? friend.certificates
        : [];
      for (const certificate of certificates) {
        await this.#friendKeys.offer(identity, certificate, now);
      }
    }
    for (const id of removed) {
      this.#friendKeys.forget(id);
      await this.#replay.forget(id);
    }
  }

  /** Starts connecting (signed in, and the device has network). */
  start(): void {
    this.#relay.start();
  }

  /** Closes the connection and writes the replay state. */
  async stop(): Promise<void> {
    this.#relay.stop();
    await this.#queue;
    await this.#replay.flush();
  }

  /**
   * The identity was deleted on this device: closes the connection and deletes the location
   * keys and the replay state, also what a write still under way would leave behind.
   */
  async discard(): Promise<void> {
    this.#relay.stop();
    await this.#queue;
    this.#friends = new Map();
    this.#friendKeys.clear();
    await this.#replay.clear();
    await this.#own.clear();
  }

  /** Writes the replay state (it is written behind; call this before the page goes). */
  flush(): Promise<void> {
    return this.#replay.flush();
  }

  /**
   * Makes sure the server has this device's current location key: a new one every 12 hours.
   * `again` uploads it even if this session did so already (after a reconnect: the server
   * may have lost it; uploading the same certificate twice costs nothing).
   */
  async uploadKey(again = false): Promise<'uploaded' | 'unchanged' | 'failed'> {
    const certificate = await this.#own.current(this.#now());
    if (!again && certificate.keyId === this.#uploaded) return 'unchanged';
    const result = await this.#options.uploadLocationKey(certificate).catch(() => ({ ok: false }));
    if (!result.ok) return 'failed';
    this.#uploaded = certificate.keyId;
    return 'uploaded';
  }

  /**
   * Sends one update to every friend this device shares with. Null while not connected:
   * positions are not queued.
   */
  async send(update: {
    precise: LocationFix;
    /** The position reduced on this device, for friends set to approximate. */
    approximate: LocationFix;
    retainUntil: number | null;
  }): Promise<{ sent: number; withoutKey: string[] } | null> {
    if (this.#relay.state !== 'connected') return null;
    const friends = [...this.#friends.values()].filter((friend) => friend.active);
    const sealed = await this.#sender.seal({ friends, ...update }, this.#now());
    if (sealed.withoutKey.length) this.#options.onKeysWanted?.();
    // Sealing awaits: the user may have removed a friend, or changed what they get, since.
    // Only what the settings now still allow goes out (review of 2026-12-20, C11).
    const sealedFor = new Map(friends.map((friend) => [friend.pin.identityId, friend]));
    const current = sealed.envelopes.filter((envelope) =>
      this.#mayStillSend(sealedFor.get(envelope.recipientId), envelope.retainUntil),
    );
    let sent = 0;
    for (let at = 0; at < current.length; at += MAX_ENVELOPES_PER_MESSAGE) {
      const envelopes = current.slice(at, at + MAX_ENVELOPES_PER_MESSAGE);
      if (!this.#relay.send({ type: 'location', envelopes })) break;
      sent += envelopes.length;
    }
    this.stats.sent += sent;
    return { sent, withoutKey: sealed.withoutKey };
  }

  /**
   * Whether an envelope sealed for `then` may still go to that friend: still active and
   * verified with the same keys, still shared with, not more precise and not kept longer
   * than this device now allows.
   */
  #mayStillSend(then: FeedFriend | undefined, retainUntil: number | null): boolean {
    if (!then) return false;
    const now = this.#active(then.pin.identityId);
    const identity = now && verifiedIdentity(now.pin);
    if (!now || !identity) return false;
    const { permissions } = now;
    return (
      now.pin.signingKey === then.pin.signingKey &&
      now.pin.encryptionKey === then.pin.encryptionKey &&
      permissions.shareMyLocation &&
      (permissions.locationPrecision === 'precise' ||
        then.permissions.locationPrecision !== 'precise') &&
      (retainUntil === null || !permissions.shareOnlyWhileActive)
    );
  }

  /**
   * This user's profile, sealed for one friend. Null unless both sides compared the safety
   * number and the friend has a location key in use.
   */
  async sealProfile(friendId: string, profile: OwnProfile): Promise<EncryptedProfile | null> {
    const friend = this.#active(friendId);
    const identity = friend && verifiedIdentity(friend.pin);
    const key = identity && this.#friendKeys.current(identity, this.#now());
    if (!identity || !key) return null;
    return sealOwnProfile({ identity: this.#options.identity, friend: identity, key, profile });
  }

  /**
   * What the server handed out as a friend's profile, checked and opened
   * (`openFriendProfile`). The friend must be pinned here and verified by this user.
   */
  async openProfile(friendId: string, encrypted: unknown): Promise<OpenedProfile> {
    const friend = this.#friends.get(friendId);
    if (!friend) return { ok: false, problem: 'unknown-sender' };
    return openFriendProfile({
      identity: this.#options.identity,
      pin: friend.pin,
      keys: this.#own,
      encrypted,
      now: this.#now(),
    });
  }

  async #handle(message: ServerMessage): Promise<void> {
    switch (message.type) {
      case 'welcome':
        break;
      case 'presence':
        if (!this.#active(message.identityId)) break;
        this.#options.onEvent({
          kind: 'presence',
          friendId: message.identityId,
          connected: message.online,
        });
        break;
      case 'location': {
        // Whether it is live or held is judged by its timestamp, not by what the server says.
        const result = await this.#receiver.receive(message.envelope, this.#now());
        if (!result.ok) {
          this.stats.refused[result.problem] = (this.stats.refused[result.problem] ?? 0) + 1;
          break;
        }
        this.stats.received++;
        this.#options.onEvent({
          kind: 'position',
          friendId: result.senderId,
          payload: result.payload,
          retainUntil: result.retainUntil,
          held: result.held,
        });
        break;
      }
      case 'sharingStopped':
        if (!this.#friends.has(message.identityId)) break;
        // The server must not bring the last position back after this.
        await this.#replay.stopped(message.identityId);
        this.#options.onEvent({ kind: 'stopped', friendId: message.identityId });
        break;
      case 'locationKey': {
        // Kept only if the pinned key signed it; used only while the friend is active.
        const friend = this.#friends.get(message.identityId);
        const identity = friend && verifiedIdentity(friend.pin);
        if (identity) await this.#friendKeys.offer(identity, message.certificate, this.#now());
        break;
      }
      case 'profile':
        if (this.#friends.has(message.identityId)) {
          this.#options.onProfile?.(message.identityId, message.profile);
        }
        break;
      case 'rejected':
        this.stats.rejected[message.code] = (this.stats.rejected[message.code] ?? 0) + 1;
        this.#options.onRejected?.(message.code);
        break;
    }
  }
}
