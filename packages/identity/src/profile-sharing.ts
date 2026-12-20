import {
  base64url,
  fingerprint,
  fromBase64url,
  openProfile,
  publicIdentity,
  sealProfile,
  validDisplayName,
  type IdentityKeys,
  type ProfileFailure,
  type ProfileHeader,
  type PublicIdentity,
} from '@event-map/crypto';
import { parseEncryptedProfile, type EncryptedProfile, type ProfileFor } from '@event-map/protocol';
import type { FriendEntry } from './friendship.ts';
import type { OwnLocationKeys } from './location-keys.ts';
import { verifiedIdentity } from './location-sharing.ts';
import type { FriendDisplay, PinnedFriend } from './store.ts';

/*
 * Display name and avatar between verified friends (docs/CRYPTOGRAPHY.md, "Profile"). The
 * own profile is sealed for each friend on this device; a friend's profile counts only
 * after it opened with the pinned signing key, validated, and is newer than the one kept.
 */

/** This user's own profile. `version` 0: never set, nothing is sent. */
export interface OwnProfile {
  version: number;
  name: string;
  avatar: number;
}

export const NO_PROFILE: OwnProfile = { version: 0, name: '', avatar: 0 };

/**
 * The highest version the server takes (`MAX_PROFILE_VERSION` in `hub.rs`): more changes than
 * anyone makes. `caughtUp` believes the server only below it, so that the version it continues
 * with is one the server takes, and a server that names a higher one cannot drive the counter
 * to where it ends (review of 2026-12-20, S11).
 */
export const MAX_BELIEVED_VERSION = 2 ** 40;

/** The next version of the own profile, or null when the name is not one to send. */
export function changedProfile(
  current: OwnProfile,
  change: { name: string; avatar: number },
): OwnProfile | null {
  const name = change.name.normalize('NFC').trim();
  if (!validDisplayName(name)) return null;
  if (name === current.name && change.avatar === current.avatar) return current;
  return { version: current.version + 1, name, avatar: change.avatar };
}

/**
 * The own profile, sealed to a friend's location key. The caller has checked that the
 * friend is verified on both sides; `key` is the friend's location key in use.
 */
export async function sealOwnProfile(options: {
  identity: IdentityKeys;
  friend: PublicIdentity;
  key: { keyId: string; key: CryptoKey };
  profile: OwnProfile;
}): Promise<EncryptedProfile> {
  const { identity, friend, key, profile } = options;
  const header: ProfileHeader = {
    senderId: identity.identityId,
    recipientId: friend.identityId,
    profileVersion: profile.version,
    keyId: key.keyId,
    senderFingerprint: await fingerprint(await publicIdentity(identity)),
    recipientFingerprint: await fingerprint(friend),
  };
  const ciphertext = await sealProfile(
    identity,
    header,
    { name: profile.name, avatar: profile.avatar },
    key.key,
  );
  return { profileVersion: profile.version, keyId: key.keyId, ciphertext: base64url(ciphertext) };
}

export type ProfileProblem =
  /** Not the form of a profile. */
  | 'malformed'
  /** Not from a friend whose key this user verified. */
  | 'unknown-sender'
  /** Not newer than the profile this device keeps for the friend. */
  | 'not-newer'
  /** Sealed to a location key this device does not hold. */
  | 'unknown-key'
  | ProfileFailure;

export type OpenedProfile =
  { ok: true; profile: FriendDisplay } | { ok: false; problem: ProfileProblem };

/**
 * Checks and opens what the server handed out as a friend's profile, in the order the
 * design gives: the form; from a pinned friend this user verified; newer than the one
 * kept; to a location key this device holds; then decryption, the signature of the pinned
 * key, and the content.
 */
export async function openFriendProfile(options: {
  identity: IdentityKeys;
  pin: PinnedFriend;
  keys: OwnLocationKeys;
  /** From the server, whatever its type says. */
  encrypted: unknown;
  now: number;
}): Promise<OpenedProfile> {
  const { identity, pin, keys, now } = options;
  const fail = (problem: ProfileProblem): OpenedProfile => ({ ok: false, problem });
  const encrypted = parseEncryptedProfile(options.encrypted);
  if (!encrypted) return fail('malformed');
  const sender = verifiedIdentity(pin);
  if (!sender || sender.identityId === identity.identityId) return fail('unknown-sender');
  if (encrypted.profileVersion <= (pin.profile?.version ?? 0)) return fail('not-newer');
  const keyPair = await keys.keyPair(encrypted.keyId, now);
  if (!keyPair) return fail('unknown-key');
  const header: ProfileHeader = {
    senderId: sender.identityId,
    recipientId: identity.identityId,
    profileVersion: encrypted.profileVersion,
    keyId: encrypted.keyId,
    senderFingerprint: await fingerprint(sender),
    recipientFingerprint: await fingerprint(await publicIdentity(identity)),
  };
  const opened = await openProfile(
    keyPair,
    header,
    sender.signingKey,
    fromBase64url(encrypted.ciphertext),
  );
  if (!opened.ok) return fail(opened.failure);
  return { ok: true, profile: { version: encrypted.profileVersion, ...opened.profile } };
}

/**
 * The own profile with a version above every one the server holds for a friend. This
 * device may have lost its profile and started again at 1 while friends keep a higher
 * version: they would ignore everything it sends. The same object when nothing is ahead,
 * and when no profile was set.
 */
export function caughtUp(own: OwnProfile, entries: readonly FriendEntry[]): OwnProfile {
  if (own.version <= 0) return own;
  let highest = own.version;
  for (const entry of entries) {
    const held = entry.server?.myProfileVersion;
    if (
      typeof held === 'number' &&
      Number.isSafeInteger(held) &&
      held < MAX_BELIEVED_VERSION &&
      held > highest
    ) {
      highest = held;
    }
  }
  return highest === own.version ? own : { ...own, version: highest + 1 };
}

/**
 * The friends the own profile has to be sent to: verified on both sides, and the server
 * holds another version for them than the current one (or none: a new friend, or a server
 * that lost it). Nobody while no profile was ever set.
 */
export function profileRecipients(entries: readonly FriendEntry[], own: OwnProfile): string[] {
  if (own.version <= 0) return [];
  return entries
    .filter(
      (entry) => entry.status === 'verified' && entry.server?.myProfileVersion !== own.version,
    )
    .map((entry) => entry.identityId);
}

/** How many profiles go into one `PUT /profiles` (the server takes this many). */
export const MAX_PROFILES_PER_REQUEST = 64;
/** A friend for whom the server still holds another version is sent the profile again
 * after this time, not at every look at the friend list. */
export const PROFILE_RETRY_MS = 10 * 60 * 1000;

/** The preset symbols that avatar numbers 1 to 16 stand for, as code points. Their order is
 * part of the protocol: a number means the same symbol on every device. */
const AVATAR_CODE_POINTS = [
  0x1f680, 0x1f984, 0x1f419, 0x1f916, 0x1f47e, 0x1f98a, 0x1f427, 0x1f344, 0x26a1, 0x1f308, 0x1f3a7,
  0x1f52d, 0x1f9e9, 0x1f355, 0x1f431, 0x1f335,
];
export const AVATAR_SYMBOLS: readonly string[] = AVATAR_CODE_POINTS.map((point) =>
  String.fromCodePoint(point),
);
/** The symbol of an avatar number, or null for none and for numbers that are not known. */
export const avatarSymbol = (avatar: number): string | null => AVATAR_SYMBOLS[avatar - 1] ?? null;

export interface ProfileSyncOptions {
  /** The feed, which holds the location keys (`LocationFeed`). */
  seal: (friendId: string, profile: OwnProfile) => Promise<EncryptedProfile | null>;
  open: (friendId: string, encrypted: unknown) => Promise<OpenedProfile>;
  /** `FriendsClient.putProfiles`. */
  upload: (profiles: ProfileFor[]) => Promise<{ ok: boolean }>;
  /** Stores a friend's profile with their pin, if it is still newer than the one kept. */
  save: (friendId: string, profile: FriendDisplay) => Promise<unknown>;
  own: () => OwnProfile;
  /** Stores the own profile after its version was raised (`caughtUp`). */
  replaceOwn: (profile: OwnProfile) => void;
  now?: () => number;
}

/**
 * Keeps profiles in step with the friend list: opens what friends sent, and sends the own
 * profile to the friends who do not have its current version.
 */
export class ProfileSync {
  readonly #options: ProfileSyncOptions;
  readonly #now: () => number;
  /** Profiles that did not open (friend, version, key), so they are not tried again at
   * every look at the friend list. */
  readonly #refused = new Set<string>();
  /** When the own profile was last uploaded for a friend, and in which version. */
  readonly #sent = new Map<string, { version: number; at: number }>();
  #running: Promise<void> | null = null;
  #again: readonly FriendEntry[] | null = null;

  constructor(options: ProfileSyncOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** Opens what the server handed out as a friend's profile, and stores it if it counts. */
  async accept(friendId: string, encrypted: unknown): Promise<void> {
    const parsed = parseEncryptedProfile(encrypted);
    if (!parsed) return;
    const key = `${friendId} ${parsed.profileVersion} ${parsed.keyId}`;
    if (this.#refused.has(key)) return;
    const opened = await this.#options.open(friendId, parsed);
    if (opened.ok) await this.#options.save(friendId, opened.profile);
    else if (opened.problem !== 'not-newer') this.#refused.add(key);
  }

  /**
   * One pass over the friend list. Passes do not overlap: a call during one runs once
   * more after it, with the newest list.
   */
  sync(entries: readonly FriendEntry[]): Promise<void> {
    if (this.#running) {
      this.#again = entries;
      return this.#running;
    }
    const run = async () => {
      let next: readonly FriendEntry[] | null = entries;
      while (next) {
        const current = next;
        this.#again = null;
        await this.#pass(current);
        next = this.#again;
      }
    };
    this.#running = run().finally(() => (this.#running = null));
    return this.#running;
  }

  async #pass(entries: readonly FriendEntry[]): Promise<void> {
    for (const entry of entries) {
      const theirs = entry.server?.profile;
      if (theirs && entry.pin?.verified) await this.accept(entry.identityId, theirs);
    }
    const own = caughtUp(this.#options.own(), entries);
    if (own !== this.#options.own()) this.#options.replaceOwn(own);
    const now = this.#now();
    const sealed: ProfileFor[] = [];
    for (const friendId of profileRecipients(entries, own)) {
      const sent = this.#sent.get(friendId);
      if (sent && sent.version === own.version && now - sent.at < PROFILE_RETRY_MS) continue;
      const profile = await this.#options.seal(friendId, own);
      if (profile) sealed.push({ recipientId: friendId, profile });
    }
    for (let from = 0; from < sealed.length; from += MAX_PROFILES_PER_REQUEST) {
      const chunk = sealed.slice(from, from + MAX_PROFILES_PER_REQUEST);
      // Refused or unreachable: the next pass tries again.
      if (!(await this.#options.upload(chunk)).ok) return;
      for (const { recipientId } of chunk) {
        this.#sent.set(recipientId, { version: own.version, at: now });
      }
    }
  }
}
