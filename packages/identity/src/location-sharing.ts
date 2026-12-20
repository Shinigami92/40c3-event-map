import {
  LOCATION_PROTOCOL_VERSION,
  base64url,
  fingerprint,
  fromBase64url,
  inVenue,
  openLocation,
  publicIdentity,
  sealLocation,
  type IdentityKeys,
  type LocationHeader,
  type LocationPayload,
  type OpenFailure,
  type PublicIdentity,
  type VenueFrame,
} from '@event-map/crypto';
import type { EncryptedLocationEnvelope, FriendPermissions } from '@event-map/protocol';
import { pinnedIdentity } from './friendship.ts';
import type { FriendLocationKeys, OwnLocationKeys } from './location-keys.ts';
import type { ReplayGuard, ReplayProblem } from './replay.ts';
import type { PinnedFriend } from './store.ts';

/*
 * Sending and receiving positions end to end (docs/CRYPTOGRAPHY.md, "Location envelope").
 * Who gets what is decided here, on the device: only friends whose key this user verified,
 * only with the settings kept on this device, and at the precision set for each friend.
 */

/** A position as it goes into an envelope, without the fields the sender adds. */
export type LocationFix = Omit<LocationPayload, 'timestamp' | 'sequence' | 'sessionId'>;

/** A pinned friend with this device's settings for them (`devicePermissions`). */
export interface SharingFriend {
  pin: PinnedFriend;
  permissions: FriendPermissions;
}

/** The pinned keys of a friend, if this user verified them. Nothing is encrypted to, and
 * nothing is accepted from, a key that was not verified, or one whose identity was revoked. */
export function verifiedIdentity(pin: PinnedFriend): PublicIdentity | null {
  return pin.verified && !pin.revoked ? pinnedIdentity(pin) : null;
}

export interface SealedUpdate {
  /** One per friend who gets this update. */
  envelopes: EncryptedLocationEnvelope[];
  /** Friends who would get it, but have no valid location key: nothing was made for them. */
  withoutKey: string[];
}

export class LocationSender {
  readonly #identity: IdentityKeys;
  readonly #sessionId: string;
  readonly #keys: FriendLocationKeys;
  /** Per recipient: a shared counter would tell each friend how many others there are. */
  readonly #sequences = new Map<string, number>();
  #fingerprint: Promise<Uint8Array> | null = null;

  constructor(options: { identity: IdentityKeys; sessionId: string; keys: FriendLocationKeys }) {
    this.#identity = options.identity;
    this.#sessionId = options.sessionId;
    this.#keys = options.keys;
  }

  #ownFingerprint(): Promise<Uint8Array> {
    this.#fingerprint ??= publicIdentity(this.#identity).then(fingerprint);
    return this.#fingerprint;
  }

  /**
   * The envelopes of one update: one for each friend who is verified, whom this device
   * shares with, and who has a valid location key. `approximate` is the position reduced
   * on this device (`createApproximator`); friends set to approximate never get another.
   * `retainUntil` is this user's retention; "only while active" turns it off for a friend.
   */
  async seal(
    update: {
      friends: readonly SharingFriend[];
      precise: LocationFix;
      approximate: LocationFix;
      retainUntil: number | null;
    },
    now: number,
  ): Promise<SealedUpdate> {
    const result: SealedUpdate = { envelopes: [], withoutKey: [] };
    const senderFingerprint = await this.#ownFingerprint();
    for (const { pin, permissions } of update.friends) {
      const friend = verifiedIdentity(pin);
      if (
        !friend ||
        !permissions.shareMyLocation ||
        friend.identityId === this.#identity.identityId
      ) {
        continue;
      }
      const key = this.#keys.current(friend, now);
      if (!key) {
        result.withoutKey.push(friend.identityId);
        continue;
      }
      const sequence = (this.#sequences.get(friend.identityId) ?? 0) + 1;
      this.#sequences.set(friend.identityId, sequence);
      const retainUntil = permissions.shareOnlyWhileActive ? null : update.retainUntil;
      const header: LocationHeader = {
        protocolVersion: LOCATION_PROTOCOL_VERSION,
        senderId: this.#identity.identityId,
        recipientId: friend.identityId,
        sessionId: this.#sessionId,
        sequence,
        timestamp: now,
        retainUntil,
        keyId: key.keyId,
        senderFingerprint,
        recipientFingerprint: await fingerprint(friend),
      };
      const fix = permissions.locationPrecision === 'precise' ? update.precise : update.approximate;
      const payload: LocationPayload = {
        ...fix,
        // Whatever the caller passed: a friend set to approximate is told so.
        approximate: permissions.locationPrecision === 'precise' ? fix.approximate : true,
        timestamp: now,
        sequence,
        sessionId: this.#sessionId,
      };
      const ciphertext = await sealLocation(this.#identity, header, payload, key.key);
      result.envelopes.push({
        protocolVersion: header.protocolVersion,
        senderId: header.senderId,
        recipientId: header.recipientId,
        sessionId: header.sessionId,
        sequence,
        timestamp: now,
        retainUntil,
        keyId: key.keyId,
        ciphertext: base64url(ciphertext),
      });
    }
    return result;
  }
}

export type ReceiveProblem =
  | 'version'
  /** Addressed to someone else. */
  | 'not-for-me'
  /** Not from a friend whose key this user verified, or from one this user chose not to
   * see. */
  | 'unknown-sender'
  /** Encrypted to a location key this device does not hold. */
  | 'unknown-key'
  /** `ciphertext` is not base64url. */
  | 'malformed'
  | ReplayProblem
  | OpenFailure
  /** A floor or coordinates the venue does not have. */
  | 'out-of-venue';

export type Received =
  | {
      ok: true;
      senderId: string;
      /** What the friend's device claims: nothing here says that it is true. */
      payload: LocationPayload;
      retainUntil: number | null;
      /** Too old to be live: the last known position, within the sender's retention. */
      held: boolean;
    }
  | { ok: false; problem: ReceiveProblem };

export class LocationReceiver {
  readonly #identity: IdentityKeys;
  readonly #keys: OwnLocationKeys;
  readonly #replay: ReplayGuard;
  readonly #frame: VenueFrame;
  readonly #friend: (identityId: string) => SharingFriend | null;
  #fingerprint: Promise<Uint8Array> | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: {
    identity: IdentityKeys;
    keys: OwnLocationKeys;
    replay: ReplayGuard;
    frame: VenueFrame;
    /** The pin and this device's settings for an identity, or null if it is no friend. */
    friend: (identityId: string) => SharingFriend | null;
  }) {
    this.#identity = options.identity;
    this.#keys = options.keys;
    this.#replay = options.replay;
    this.#frame = options.frame;
    this.#friend = options.friend;
  }

  /** Writes the replay state (`ReplayGuard.flush`). */
  flush(): Promise<void> {
    return this.#replay.flush();
  }

  /**
   * Checks and opens an envelope the server delivered, in the order the design gives. One
   * at a time: the replay rule must see every accepted envelope before the next is checked.
   */
  receive(envelope: EncryptedLocationEnvelope, now: number): Promise<Received> {
    const result = this.#queue.then(() => this.#receive(envelope, now));
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async #receive(envelope: EncryptedLocationEnvelope, now: number): Promise<Received> {
    const fail = (problem: ReceiveProblem): Received => ({ ok: false, problem });
    // 1. The version.
    if (envelope.protocolVersion !== LOCATION_PROTOCOL_VERSION) return fail('version');
    // 2. For this device, from a verified friend it wants to see, to a key it holds.
    if (envelope.recipientId !== this.#identity.identityId) return fail('not-for-me');
    const friend = this.#friend(envelope.senderId);
    const sender = friend && verifiedIdentity(friend.pin);
    if (!friend || !sender || sender.identityId !== envelope.senderId) {
      return fail('unknown-sender');
    }
    if (!friend.permissions.allowViewingTheirLocation) return fail('unknown-sender');
    const keyPair = await this.#keys.keyPair(envelope.keyId, now);
    if (!keyPair) return fail('unknown-key');
    this.#fingerprint ??= publicIdentity(this.#identity).then(fingerprint);
    const header: LocationHeader = {
      protocolVersion: envelope.protocolVersion,
      senderId: envelope.senderId,
      recipientId: envelope.recipientId,
      sessionId: envelope.sessionId,
      sequence: envelope.sequence,
      timestamp: envelope.timestamp,
      retainUntil: envelope.retainUntil,
      keyId: envelope.keyId,
      // The pinned keys, not anything the server sent with the envelope.
      senderFingerprint: await fingerprint(sender),
      recipientFingerprint: await this.#fingerprint,
    };
    // 3. Freshness and replay, without recording anything yet.
    await this.#replay.ready();
    const verdict = this.#replay.check(sender.identityId, envelope, now);
    if (!verdict.ok) return fail(verdict.problem);
    // 4 to 6. Decrypt, verify the signature inside, compare the payload with the header.
    let ciphertext: Uint8Array;
    try {
      ciphertext = fromBase64url(envelope.ciphertext);
    } catch {
      return fail('malformed');
    }
    let opened: Awaited<ReturnType<typeof openLocation>>;
    try {
      opened = await openLocation(keyPair, header, sender.signingKey, ciphertext);
    } catch {
      // A header that cannot be built (`retainUntil` 0, for one).
      return fail('malformed');
    }
    if (!opened.ok) return fail(opened.failure);
    if (!inVenue(opened.payload, this.#frame)) return fail('out-of-venue');
    // The checks above awaited: the user may have removed the friend, or a revocation may
    // have come, since step 2. Ask again (review of 2026-12-20, C11).
    const still = this.#friend(envelope.senderId);
    if (
      !still ||
      !verifiedIdentity(still.pin) ||
      !still.permissions.allowViewingTheirLocation ||
      still.pin.signingKey !== friend.pin.signingKey
    ) {
      return fail('unknown-sender');
    }
    // 7. Only now does the envelope count.
    this.#replay.record(sender.identityId, envelope);
    return {
      ok: true,
      senderId: sender.identityId,
      payload: opened.payload,
      retainUntil: envelope.retainUntil,
      held: verdict.kind === 'held',
    };
  }
}
