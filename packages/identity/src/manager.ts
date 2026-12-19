import { generateIdentity, lockSigningKey, publicIdentity, sign, verify } from '@event-map/crypto';
import type { AuthClient } from './auth-client.ts';
import type { IdentityStore, StoredIdentity } from './store.ts';

/*
 * The identity on this device and its server session (SPEC.md §9). There is no recovery: the
 * user must acknowledge that before an identity is created.
 */

export type SessionState =
  /** No identity on this device. */
  | 'none'
  /** An identity, signed in. */
  | 'signed-in'
  /** An identity, but the server cannot be reached; retry later. */
  | 'offline'
  /** The server refused this identity (for example its ID is taken by other keys). */
  | 'rejected'
  /** The identity was revoked with its revocation code. It can never be used again. */
  | 'revoked'
  /** Signed in, but the browser did not keep the session cookie (cookies blocked). Signing
   * in again would not help, so callers must not loop on it. */
  | 'no-session';

/** Whether the stored keys still sign so that their public key verifies. */
async function signs(identity: StoredIdentity): Promise<boolean> {
  const message = crypto.getRandomValues(new Uint8Array(32));
  const { signingKey } = await publicIdentity(identity);
  return verify(signingKey, message, await sign(identity, message));
}

export class IdentityManager {
  readonly #store: IdentityStore;
  readonly #auth: AuthClient;
  readonly #now: () => number;

  constructor(store: IdentityStore, auth: AuthClient, now: () => number = Date.now) {
    this.#store = store;
    this.#auth = auth;
    this.#now = now;
  }

  async load(): Promise<StoredIdentity | null> {
    const identity = await this.#store.load();
    return identity && this.#lockSigningKey(identity);
  }

  /**
   * Identities created before the signing key was non-extractable get it locked once. The
   * locked copy replaces the stored one only if it reads back and signs: a browser that
   * cannot keep it would otherwise lose the identity, so the old record is written back.
   */
  async #lockSigningKey(identity: StoredIdentity): Promise<StoredIdentity> {
    if (!identity.signing.privateKey.extractable) return identity;
    const locked = await lockSigningKey(identity);
    try {
      await this.#store.save(locked);
      const loaded = await this.#store.load();
      if (loaded && !loaded.signing.privateKey.extractable && (await signs(loaded))) {
        return loaded;
      }
    } catch {
      // Below: keep the identity as it was.
    }
    await this.#store.save(identity);
    return identity;
  }

  /**
   * Creates the identity, stores it on this device and registers it. `acknowledged` must be
   * the user's explicit confirmation that a lost identity cannot be recovered.
   */
  async create(acknowledged: true): Promise<{ identity: StoredIdentity; state: SessionState }> {
    if (acknowledged !== true) throw new Error('the no-recovery notice must be acknowledged');
    if (await this.#store.load()) throw new Error('an identity exists on this device');
    const keys = await generateIdentity();
    // Stored before registering, so a network failure cannot lose the keys.
    const identity: StoredIdentity = { ...keys, createdAt: this.#now(), registered: false };
    await this.#store.save(identity);
    // Some browsers accept the write and keep nothing (storage blocked or full, private
    // browsing): say so, instead of showing the empty form again.
    if (!(await this.#store.load())) {
      throw new Error('this browser did not keep the identity in its storage (IndexedDB)');
    }
    return { identity, state: await this.connect() };
  }

  /**
   * Makes sure the server knows this identity and this browser has a session: keeps a valid
   * session, signs in otherwise, and registers if the server does not know the identity
   * (never registered, kept only in memory by a server without a database, or deleted
   * after long inactivity; friendships are then gone).
   */
  async connect(): Promise<SessionState> {
    const identity = await this.load();
    if (!identity) return 'none';
    if ((await this.#auth.session()) === identity.identityId) return 'signed-in';
    let result = identity.registered ? await this.#auth.login(identity) : 'unknown-identity';
    if (result === 'unknown-identity') {
      result = await this.#auth.register(identity);
      if (result === 'ok' && !identity.registered) {
        await this.#store.save({ ...identity, registered: true });
      }
    }
    switch (result) {
      case 'ok':
        // The session is a cookie: only a request that carries it shows it was kept.
        return (await this.#auth.session()) === identity.identityId ? 'signed-in' : 'no-session';
      case 'unreachable':
        return 'offline';
      case 'revoked':
        return 'revoked';
      default:
        return 'rejected';
    }
  }

  /** Ends the session on the server; the identity stays on this device. */
  signOut(): Promise<void> {
    return this.#auth.logout();
  }

  /**
   * Deletes the identity everywhere (after the user confirmed): first on the server, which
   * ends the friendships and removes the public keys, then the keys on this device. Keeps
   * everything when the server cannot be reached, so the user can try again.
   */
  async delete(): Promise<'deleted' | 'unreachable' | 'rejected'> {
    const identity = await this.#store.load();
    if (!identity) return 'deleted';
    // Signs in first; an identity the server forgot (no database) is registered again,
    // which costs nothing and makes the deletion uniform.
    const state = await this.connect();
    if (state === 'offline') return 'unreachable';
    if (state !== 'signed-in') return 'rejected';
    const result = await this.#auth.deleteIdentity();
    if (result !== 'ok') return result;
    await this.#store.clear();
    return 'deleted';
  }

  /** Deletes the identity from this device only; the server keeps its public keys. */
  async forget(): Promise<void> {
    await this.#auth.logout();
    await this.#store.clear();
  }
}
