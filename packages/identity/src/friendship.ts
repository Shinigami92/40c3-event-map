import {
  base64url,
  fingerprint,
  fromBase64url,
  invitationCommitment,
  responseCommitment,
  sameBytes,
  sha256,
  strictPoint,
  nameSkeleton,
  usableEncryptionKey,
  uuidBytes,
  type PublicIdentity,
} from '@event-map/crypto';
import type {
  FriendInfo,
  FriendPermissions,
  InvitationState,
  PublicIdentityBundle,
} from '@event-map/protocol';
import type { ApiError, FriendsApi } from './friends-client.ts';
import { invitationLink, responseLink, type ScannedLink } from './invite-links.ts';
import { DEFAULT_PERMISSIONS, devicePermissions } from './sharing.ts';
import type { PinnedFriend, PinStore } from './store.ts';

/*
 * The invitation flow (SPEC.md §10, docs/CRYPTOGRAPHY.md "Friend connections") and the
 * friend list as this device trusts it.
 *
 * Trust comes only from what the user saw: a scanned code (which commits to the keys) or a compared safety
 * number. Keys from the server are checked against that and pinned; a different key later
 * is a warning, never silently accepted.
 */

export function isUuid(text: string): boolean {
  try {
    uuidBytes(text);
    return true;
  } catch {
    return false;
  }
}

export function decodeBundle(bundle: PublicIdentityBundle): PublicIdentity | null {
  try {
    const signingKey = fromBase64url(bundle.signingKey);
    const encryptionKey = fromBase64url(bundle.encryptionKey);
    // A small-order or off-curve signing key: never pin one. The server refuses them at
    // registration, so this only matters if it is bypassed.
    if (!isUuid(bundle.identityId) || !strictPoint(signingKey) || encryptionKey.length !== 32) {
      return null;
    }
    return { identityId: bundle.identityId, signingKey, encryptionKey };
  } catch {
    return null;
  }
}

// One check for every key that anything is encrypted to (`packages/crypto`, `hpke.ts`).
export { sameBytes, usableEncryptionKey };

export function pinnedIdentity(pin: PinnedFriend): PublicIdentity {
  return {
    identityId: pin.identityId,
    signingKey: fromBase64url(pin.signingKey),
    encryptionKey: fromBase64url(pin.encryptionKey),
  };
}

// ------------------------------------------------------------------------ friend list

export type FriendStatus =
  /** Both sides checked the keys. */
  | 'verified'
  /** This side checked; the friend has not yet. */
  | 'awaiting-their-check'
  /** Connected by link or code: compare the safety number. */
  | 'unverified'
  /** The server now reports a different key than the one pinned. */
  | 'key-changed'
  /** Confirmed here, the friend has not confirmed yet. */
  | 'pending'
  /** Pinned here, but the server knows no such friendship (removed, or the server forgot). */
  | 'ended'
  /** A friendship on the server this device never confirmed. */
  | 'unknown'
  /** The friend revoked this identity, proven by their signature. Permanent. */
  | 'revoked';

/** The name of a friend this user gave no name. */
export const DEFAULT_FRIEND_NAME = 'Friend';

export interface FriendEntry {
  identityId: string;
  /** The name this user gave the friend; without one, the friend's own display name. */
  name: string;
  /** The friend's own display name from their profile, if they set one. */
  displayName: string | null;
  /** The friend's avatar from their profile: 0 for none, or the number of a symbol. */
  avatar: number;
  /**
   * Another friend carries this friend's display name, as their display name or as the
   * name this user gave them (compared by `nameSkeleton`): the user is warned.
   */
  sharedName: boolean;
  status: FriendStatus;
  pin: PinnedFriend | null;
  /** The keys the server reports now, and its copy of the sharing settings. */
  server: FriendInfo | null;
  /** This user's sharing settings, as this device decides them. Null for a friendship this
   * device never confirmed. */
  permissions: FriendPermissions | null;
}

/** How long a confirmed invitation may wait for the other side (the server allows 10 min). */
const PENDING_MS = 15 * 60 * 1000;

export function reconcile(
  server: readonly FriendInfo[],
  pins: readonly PinnedFriend[],
  now: number,
): FriendEntry[] {
  const byId = new Map(server.map((f) => [f.identity.identityId, f]));
  // A revoked friend the user removed is not shown, whatever the server lists for its ID.
  for (const pin of pins) if (pin.hidden) byId.delete(pin.identityId);
  const shown = pins.filter((pin) => !pin.hidden);
  const entries: FriendEntry[] = shown.map((pin) => {
    const info = byId.get(pin.identityId) ?? null;
    byId.delete(pin.identityId);
    let status: FriendStatus;
    // Before anything the server says: a revoked identity stays revoked.
    if (pin.revoked) status = 'revoked';
    else if (!info) status = now - pin.addedAt < PENDING_MS ? 'pending' : 'ended';
    else if (
      info.identity.signingKey !== pin.signingKey ||
      info.identity.encryptionKey !== pin.encryptionKey
    )
      status = 'key-changed';
    else if (!pin.verified) status = 'unverified';
    else status = info.verifiedByThem ? 'verified' : 'awaiting-their-check';
    const displayName = pin.profile?.name || null;
    return {
      identityId: pin.identityId,
      name: pin.name === DEFAULT_FRIEND_NAME && displayName ? displayName : pin.name,
      displayName,
      avatar: pin.profile?.avatar ?? 0,
      sharedName: false,
      status,
      pin,
      server: info,
      permissions: devicePermissions(pin, info?.permissions ?? null),
    };
  });
  for (const info of byId.values()) {
    entries.push({
      identityId: info.identity.identityId,
      name: 'Unknown friend',
      displayName: null,
      avatar: 0,
      sharedName: false,
      status: 'unknown',
      pin: null,
      server: info,
      permissions: null,
    });
  }
  markSharedNames(entries);
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Marks the friends whose display name another friend carries too, as their display name
 * or as the name this user gave them. A display name is the friend's own claim: two friends
 * with one name may be one of them posing as the other.
 */
function markSharedNames(entries: FriendEntry[]): void {
  const carriers = new Map<string, Set<FriendEntry>>();
  const claimed = new Set<string>();
  const add = (name: string, entry: FriendEntry) => {
    const skeleton = nameSkeleton(name);
    if (skeleton === '') return null;
    let set = carriers.get(skeleton);
    if (!set) carriers.set(skeleton, (set = new Set()));
    set.add(entry);
    return skeleton;
  };
  for (const entry of entries) {
    if (!entry.pin) continue;
    if (entry.pin.name !== DEFAULT_FRIEND_NAME) add(entry.pin.name, entry);
    const skeleton = entry.displayName ? add(entry.displayName, entry) : null;
    if (skeleton) claimed.add(skeleton);
  }
  for (const skeleton of claimed) {
    const set = carriers.get(skeleton)!;
    if (set.size > 1) for (const entry of set) entry.sharedName = true;
  }
}

// ------------------------------------------------------------------------ invitation flow

export type FlowFailure =
  /** The keys the server returned do not match the scanned code or link: possible attack. */
  | 'fingerprint-mismatch'
  /** The peer is a pinned friend, but with other keys than the ones pinned: possible attack.
   * The user must remove the old friend first (docs/CRYPTOGRAPHY.md, "Re-adding a friend"). */
  | 'key-changed'
  /** The peer is a friend who revoked this identity: it is refused for good
   * (docs/CRYPTOGRAPHY.md, "Revoking an identity"). */
  | 'revoked'
  /** A response code that belongs to another invitation. */
  | 'wrong-response'
  | 'expired'
  | 'declined'
  | 'own-invitation'
  | 'already-friends'
  | 'rate-limited'
  | 'closed'
  | 'unreachable'
  | 'signed-out'
  | 'invalid';

export interface Peer {
  identity: PublicIdentity;
  fingerprint: Uint8Array;
}

export type FlowState =
  | { step: 'idle' }
  /** The inviter shows the QR code, link and short code and waits. */
  | {
      step: 'inviting';
      invitationId: string;
      qrText: string;
      link: string;
      code: string;
      expiresAt: number;
    }
  /** The other side is known. The invitee shows `responseText` for the inviter to scan. */
  | {
      step: 'joined' | 'waiting';
      role: 'inviter' | 'invitee';
      invitationId: string;
      peer: Peer;
      verified: boolean;
      responseText: string | null;
      /** The name of the pinned friend with these keys, if this re-adds one. */
      previousName: string | null;
    }
  | { step: 'done'; friend: PinnedFriend }
  | { step: 'failed'; reason: FlowFailure };

export interface Me {
  identity: PublicIdentity;
  fingerprint: Uint8Array;
}

const failure = (error: ApiError): FlowFailure =>
  error === 'not-found' ? 'expired' : error === 'rejected' ? 'invalid' : error;

/** Runs tasks one at a time, in the order they were given. */
export type Serial = <T>(task: () => Promise<T>) => Promise<T>;

export function serialQueue(): Serial {
  let queue: Promise<unknown> = Promise.resolve();
  return (task) => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
}

/**
 * One invitation from start to end. Its actions run one at a time: a second one waits until
 * the first is through, also when that one waits for the server. `#previous` and the pin
 * that `confirm` writes belong to one action at a time (review of 2026-12-19, C6).
 */
export class InvitationFlow {
  state: FlowState = { step: 'idle' };
  readonly #client: FriendsApi;
  readonly #pins: PinStore;
  readonly #me: Me;
  readonly #origin: string;
  readonly #now: () => number;
  readonly #serial: Serial;
  #name = '';
  /** The peer's pin from before this invitation (same keys), restored if it fails. */
  #previous: PinnedFriend | null = null;

  constructor(options: {
    client: FriendsApi;
    pins: PinStore;
    me: Me;
    origin: string;
    now?: () => number;
    /**
     * Runs the flow's actions. The app passes the queue that its other writes to the pins
     * go through, so that neither works on a pin the other is changing. Default: a queue of
     * this flow's own.
     */
    serial?: Serial;
  }) {
    this.#client = options.client;
    this.#pins = options.pins;
    this.#me = options.me;
    this.#origin = options.origin;
    this.#now = options.now ?? Date.now;
    this.#serial = options.serial ?? serialQueue();
  }

  #set(state: FlowState): FlowState {
    this.state = state;
    return state;
  }

  #fail(reason: FlowFailure) {
    return this.#set({ step: 'failed', reason });
  }

  /** Creates (or regenerates) an invitation to show. */
  invite(): Promise<FlowState> {
    return this.#serial(() => this.#invite());
  }

  async #invite(): Promise<FlowState> {
    if ('invitationId' in this.state && this.state.step !== 'inviting') await this.#cancel();
    // The token is drawn here and goes only into the QR code or link; the server gets its
    // hash, and sees the token first when someone redeems it.
    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const result = await this.#client.createInvitation({
      tokenHash: base64url(await sha256(tokenBytes)),
    });
    if (!result.ok) return this.#fail(failure(result.error));
    const { invitationId, code, expiresInMs } = result.value;
    const token = base64url(tokenBytes);
    const commitment = await invitationCommitment(tokenBytes, this.#me.identity);
    return this.#set({
      step: 'inviting',
      invitationId,
      qrText: invitationLink(this.#origin, token, commitment),
      link: invitationLink(this.#origin, token, commitment, code),
      code,
      expiresAt: this.#now() + expiresInMs,
    });
  }

  /** `expected`: the commitment from the scanned code or opened link, with its token. */
  async #joined(
    state: InvitationState,
    role: 'inviter' | 'invitee',
    expected: { token: string; commitment: Uint8Array } | null,
  ): Promise<FlowState> {
    // What the server returns is checked before anything is computed from it or pinned.
    const identity = state.peer && decodeBundle(state.peer);
    const own =
      identity !== null &&
      (identity.identityId === this.#me.identity.identityId ||
        sameBytes(identity.signingKey, this.#me.identity.signingKey));
    if (
      !identity ||
      !isUuid(state.invitationId) ||
      own ||
      !(await usableEncryptionKey(identity.encryptionKey))
    ) {
      if (isUuid(state.invitationId)) await this.#client.cancel(state.invitationId);
      return this.#fail('invalid');
    }
    const peer = { identity, fingerprint: await fingerprint(identity) };
    if (
      expected &&
      !sameBytes(
        expected.commitment,
        await invitationCommitment(fromBase64url(expected.token), identity),
      )
    ) {
      await this.#client.cancel(state.invitationId);
      return this.#fail('fingerprint-mismatch');
    }
    // Re-adding a pinned friend: the same keys keep the pin and its verification; other
    // keys are never silently accepted.
    const pinned = (await this.#pins.all()).find((p) => p.identityId === identity.identityId);
    this.#previous = null;
    if (pinned?.revoked) {
      await this.#client.cancel(state.invitationId);
      return this.#fail('revoked');
    }
    if (pinned) {
      if (
        pinned.signingKey !== base64url(identity.signingKey) ||
        pinned.encryptionKey !== base64url(identity.encryptionKey)
      ) {
        await this.#client.cancel(state.invitationId);
        return this.#fail('key-changed');
      }
      this.#previous = pinned;
    }
    return this.#set({
      step: 'joined',
      role,
      invitationId: state.invitationId,
      peer,
      verified: expected !== null || pinned?.verified === true,
      previousName: pinned?.name ?? null,
      responseText:
        role === 'invitee'
          ? responseLink(
              this.#origin,
              state.invitationId,
              await responseCommitment(state.invitationId, this.#me.identity),
            )
          : null,
    });
  }

  /**
   * Redeems a scanned or opened invitation. `scanned`: read by the in-app scanner from the
   * inviter's screen. A link that came through a messenger is not a verification.
   */
  redeem(link: ScannedLink & { kind: 'invite' }, scanned: boolean): Promise<FlowState> {
    return this.#serial(() => this.#redeem(link, scanned));
  }

  async #redeem(link: ScannedLink & { kind: 'invite' }, scanned: boolean): Promise<FlowState> {
    const result = await this.#client.redeem({ token: link.token });
    if (!result.ok) return this.#fail(failure(result.error));
    // Even an unscanned link must match its own commitment: a mismatch is an attack.
    const state = await this.#joined(result.value, 'invitee', link);
    // A link from a messenger verifies nothing, unless the keys were verified before.
    if (state.step === 'joined' && !scanned) state.verified = this.#previous?.verified === true;
    return state;
  }

  redeemCode(code: string): Promise<FlowState> {
    return this.#serial(() => this.#redeemCode(code));
  }

  async #redeemCode(code: string): Promise<FlowState> {
    const result = await this.#client.redeem({ code });
    if (!result.ok) return this.#fail(failure(result.error));
    return this.#joined(result.value, 'invitee', null);
  }

  /**
   * The inviter scanned the invitee's response code. Only the inviter: the invitee's keys
   * come with the response, and an invitee checking it against the server's bundle would
   * verify whatever the server sent (review of 2026-12-19, C1).
   */
  scanResponse(link: ScannedLink): Promise<FlowState> {
    return this.#serial(() => this.#scanResponse(link));
  }

  async #scanResponse(link: ScannedLink): Promise<FlowState> {
    if (this.state.step === 'inviting') await this.#poll();
    const state = this.state;
    if (link.kind !== 'response' || !('invitationId' in state)) return state;
    if (state.step === 'inviting') return this.#fail('wrong-response');
    if (state.role !== 'inviter') return state;
    if (link.invitationId !== state.invitationId) return this.#fail('wrong-response');
    const expected = await responseCommitment(state.invitationId, state.peer.identity);
    if (!sameBytes(link.commitment, expected)) {
      await this.#client.cancel(state.invitationId);
      return this.#fail('fingerprint-mismatch');
    }
    if (state.step === 'waiting' && !state.verified) return this.#verifyAfterConfirm(state);
    return this.#set({ ...state, verified: true });
  }

  /**
   * Scanned after this side confirmed: the pin and the server learn it too, so the tick on
   * screen and the stored verification agree.
   */
  async #verifyAfterConfirm(state: Extract<FlowState, { role: unknown }>): Promise<FlowState> {
    const id = state.peer.identity.identityId;
    const pin = (await this.#pins.all()).find((p) => p.identityId === id);
    if (pin) await this.#pins.save({ ...pin, verified: true });
    // Confirming again records the verification while the friend has not confirmed; once
    // they have, the friendship exists and is verified like by a safety number.
    const result = await this.#client.confirm(state.invitationId, true);
    if (result.ok && result.value.completed) await this.#client.verify(id);
    return this.#set({ ...state, verified: true });
  }

  /** Accepts the friendship under a local name; pins the peer's key. */
  confirm(name: string): Promise<FlowState> {
    return this.#serial(() => this.#confirm(name));
  }

  async #confirm(name: string): Promise<FlowState> {
    const state = this.state;
    if (state.step !== 'joined') return state;
    // The pin as it is stored now, not as it was when the invitation joined: a revocation
    // notice may have marked it in between (review of 2026-12-20, C9).
    const identity = state.peer.identity;
    const stored = (await this.#pins.all()).find((p) => p.identityId === identity.identityId);
    if (stored?.revoked) {
      await this.#client.cancel(state.invitationId);
      return this.#fail('revoked');
    }
    if (
      stored &&
      (stored.signingKey !== base64url(identity.signingKey) ||
        stored.encryptionKey !== base64url(identity.encryptionKey))
    ) {
      await this.#client.cancel(state.invitationId);
      return this.#fail('key-changed');
    }
    this.#previous = stored ?? null;
    const previous = this.#previous;
    this.#name = name.trim() || previous?.name || DEFAULT_FRIEND_NAME;
    const pin: PinnedFriend = previous
      ? {
          ...previous,
          name: this.#name,
          verified: previous.verified || state.verified,
          addedAt: this.#now(),
          // The settings chosen on this device stay; the server starts the new friendship
          // with the default, so they are uploaded again (without a warning).
          permissionsSynced: false,
        }
      : {
          identityId: state.peer.identity.identityId,
          signingKey: base64url(state.peer.identity.signingKey),
          encryptionKey: base64url(state.peer.identity.encryptionKey),
          name: this.#name,
          verified: state.verified,
          addedAt: this.#now(),
          // The server starts a new friendship with the same default.
          permissions: DEFAULT_PERMISSIONS,
          permissionsSynced: true,
        };
    await this.#pins.save(pin);
    const result = await this.#client.confirm(state.invitationId, pin.verified);
    if (!result.ok) {
      await this.#restore(pin.identityId);
      return this.#fail(failure(result.error));
    }
    return result.value.completed
      ? this.#set({ step: 'done', friend: pin })
      : this.#set({ ...state, step: 'waiting' });
  }

  /** Checks the server for the other side: joined, confirmed, or gone. */
  poll(): Promise<FlowState> {
    return this.#serial(() => this.#poll());
  }

  async #poll(): Promise<FlowState> {
    const state = this.state;
    if (!('invitationId' in state)) return state;
    const result = await this.#client.invitation(state.invitationId);
    if (!result.ok) {
      if (result.error !== 'not-found') return state;
      return this.#ended(state.step === 'inviting' ? 'expired' : 'declined');
    }
    const current = result.value;
    if (state.step === 'inviting') {
      if (!current.peer) return state;
      // The answer must be about this invitation: a response code binds the invitation ID
      // this side created, not one the server names (C2).
      if (current.invitationId !== state.invitationId) {
        await this.#client.cancel(state.invitationId);
        return this.#fail('invalid');
      }
      return this.#joined(current, 'inviter', null);
    }
    if (state.step === 'waiting' && current.completed) {
      const pin = (await this.#pins.all()).find(
        (p) => p.identityId === state.peer.identity.identityId,
      );
      if (pin) return this.#set({ step: 'done', friend: pin });
    }
    return state;
  }

  async #ended(reason: FlowFailure): Promise<FlowState> {
    const state = this.state;
    if (state.step === 'waiting') {
      // Completed and since forgotten by the server, or declined?
      const friends = await this.#client.friends();
      const id = state.peer.identity.identityId;
      const pin = (await this.#pins.all()).find((p) => p.identityId === id);
      if (friends.ok && pin && friends.value.some((f) => f.identity.identityId === id)) {
        return this.#set({ step: 'done', friend: pin });
      }
      await this.#restore(id);
    }
    return this.#fail(reason);
  }

  /**
   * Undoes `confirm`'s pin: back to the friend's earlier pin, or none. A revocation mark set
   * meanwhile stays: it is permanent (review of 2026-12-20, C9).
   */
  async #restore(identityId: string) {
    const current = (await this.#pins.all()).find((p) => p.identityId === identityId);
    if (current?.revoked) return;
    if (this.#previous?.identityId === identityId) await this.#pins.save(this.#previous);
    else await this.#pins.remove(identityId);
  }

  /** Declines or withdraws. A completed friendship is removed from the friend list instead. */
  cancel(): Promise<FlowState> {
    return this.#serial(() => this.#cancel());
  }

  async #cancel(): Promise<FlowState> {
    const state = this.state;
    if ('invitationId' in state) {
      await this.#client.cancel(state.invitationId);
      if (state.step === 'waiting') await this.#restore(state.peer.identity.identityId);
    }
    return this.#set({ step: 'idle' });
  }
}
