import {
  createRevocation,
  encodeRevocation,
  fromBase64url,
  verifyRevocation,
  type IdentityKeys,
} from '@event-map/crypto';
import { parseRevocations } from '@event-map/protocol';
import type { ApiResult } from './friends-client.ts';
import { pinnedIdentity, type FriendEntry } from './friendship.ts';
import type { PinnedFriend } from './store.ts';

/*
 * Revoking an identity, on the devices (docs/CRYPTOGRAPHY.md, "Revoking an identity").
 *
 * The owner's device makes the revocation code, which the user keeps elsewhere. A friend's
 * device asks the server about pinned friends the server no longer lists, checks what it
 * answers against the keys it pinned, and marks the friend revoked for good.
 */

/** The revocation code of the identity these keys belong to, as text to save. */
export async function revocationCode(keys: IdentityKeys): Promise<string> {
  return encodeRevocation(await createRevocation(keys));
}

/** A pin after its identity was revoked: the mark, and no profile. Nothing undoes it. */
export function revokedPin(pin: PinnedFriend): PinnedFriend {
  const { profile: _profile, ...rest } = pin;
  return { ...rest, revoked: true };
}

/**
 * What stays of a revoked friend the user removed from the list: the ID and keys with the
 * mark, so that an invitation from this identity is still refused. No name.
 */
export function forgottenRevokedPin(pin: PinnedFriend): PinnedFriend {
  return {
    identityId: pin.identityId,
    signingKey: pin.signingKey,
    encryptionKey: pin.encryptionKey,
    name: '',
    verified: false,
    addedAt: pin.addedAt,
    revoked: true,
    hidden: true,
  };
}

/** How many IDs go into one question (the server takes this many). */
export const MAX_REVOCATION_IDS = 64;
/** A friend the server does not list is asked about again after this time: the identity may
 * be revoked after it was deleted. */
export const REVOCATION_CHECK_MS = 60 * 60 * 1000;

export interface RevocationWatchOptions {
  /** `FriendsClient.revocations`. */
  ask: (identityIds: string[]) => Promise<ApiResult<unknown>>;
  /**
   * Marks the friend revoked (`revokedPin`), if the pin still has the keys of `pin`, which
   * the notice was checked against.
   */
  mark: (pin: PinnedFriend) => Promise<unknown>;
  now?: () => number;
}

export class RevocationWatch {
  readonly #options: RevocationWatchOptions;
  readonly #now: () => number;
  /** When each friend was last asked about. */
  readonly #asked = new Map<string, number>();
  #running: Promise<string[]> | null = null;

  constructor(options: RevocationWatchOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Asks the server about the pinned friends it does not list, and marks those it can
   * prove revoked. Returns their IDs. The proof is the friend's own signature, checked
   * against the pinned keys: the server cannot make a friend look revoked.
   */
  check(entries: readonly FriendEntry[]): Promise<string[]> {
    this.#running ??= this.#check(entries).finally(() => (this.#running = null));
    return this.#running;
  }

  async #check(entries: readonly FriendEntry[]): Promise<string[]> {
    const now = this.#now();
    const pins = new Map<string, PinnedFriend>();
    for (const { pin, server } of entries) {
      if (!pin || pin.revoked || server) continue;
      const asked = this.#asked.get(pin.identityId);
      if (asked !== undefined && now - asked < REVOCATION_CHECK_MS) continue;
      pins.set(pin.identityId, pin);
    }
    const ids = [...pins.keys()];
    const revoked: string[] = [];
    for (let from = 0; from < ids.length; from += MAX_REVOCATION_IDS) {
      const chunk = ids.slice(from, from + MAX_REVOCATION_IDS);
      const answer = await this.#options.ask(chunk);
      // Not reachable or not signed in: asked again at the next look at the friend list.
      if (!answer.ok) break;
      for (const id of chunk) this.#asked.set(id, now);
      for (const notice of parseRevocations(answer.value) ?? []) {
        const pin = pins.get(notice.identityId);
        // Only friends that were asked about, each once.
        if (!pin || revoked.includes(pin.identityId)) continue;
        const valid = await verifyRevocation(
          pinnedIdentity(pin),
          fromBase64url(notice.signature),
        ).catch(() => false);
        if (!valid) continue;
        await this.#options.mark(pin);
        revoked.push(pin.identityId);
      }
    }
    return revoked;
  }
}
