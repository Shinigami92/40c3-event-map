import {
  LOCATION_KEY_PERIOD_MS,
  base64url,
  checkLocationKey,
  exportLocationKey,
  fromBase64url,
  generateLocationKey,
  importLocationKey,
  sameBytes,
  type IdentityKeys,
  type LocationKeyProblem,
  type PublicIdentity,
} from '@event-map/crypto';
import { parseLocationKeyCertificate, type LocationKeyCertificate } from '@event-map/protocol';

/*
 * Location keys on the device (docs/CRYPTOGRAPHY.md, "Location keys"): the own ones, with
 * their private keys, and the current one of each friend.
 */

/**
 * A private location key is deleted this long after its `notAfter`: the longest time an
 * envelope encrypted to it can still arrive (the longest retention of a last known
 * position, which the server enforces too).
 */
export const LOCATION_KEY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** An own location key as it is stored. */
export interface StoredLocationKey {
  keyId: string;
  notAfter: number;
  createdAt: number;
  /** The certificate's public key and signature, base64url. */
  publicKey: string;
  signature: string;
  /**
   * The private key, as a JWK: Safari on iOS reads X25519 `CryptoKey`s back from IndexedDB
   * as `null` (docs/CRYPTOGRAPHY.md, "Storage on the device").
   */
  jwk: JsonWebKey;
}

export interface LocationKeyStore {
  all(): Promise<StoredLocationKey[]>;
  save(key: StoredLocationKey): Promise<void>;
  remove(keyId: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryLocationKeyStore implements LocationKeyStore {
  readonly #keys = new Map<string, StoredLocationKey>();
  async all() {
    return [...this.#keys.values()];
  }
  async save(key: StoredLocationKey) {
    this.#keys.set(key.keyId, structuredClone(key));
  }
  async remove(keyId: string) {
    this.#keys.delete(keyId);
  }
  async clear() {
    this.#keys.clear();
  }
}

const certificateOf = (key: StoredLocationKey): LocationKeyCertificate => ({
  keyId: key.keyId,
  notAfter: key.notAfter,
  publicKey: key.publicKey,
  signature: key.signature,
});

/**
 * This device's location keys. The private keys never leave it: there is one device per
 * identity, and nothing carries them anywhere.
 */
export class OwnLocationKeys {
  readonly #store: LocationKeyStore;
  readonly #identity: IdentityKeys;
  readonly #pairs = new Map<string, { pair: CryptoKeyPair; until: number }>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(store: LocationKeyStore, identity: IdentityKeys) {
    this.#store = store;
    this.#identity = identity;
  }

  /**
   * The certificate friends should encrypt to now, to upload. Makes a new key when there is
   * none or the newest is 12 hours old, and stores it before it returns, so that no
   * certificate is ever out whose private key is not kept. Deletes the keys that nothing
   * can arrive for any more.
   */
  current(now: number): Promise<LocationKeyCertificate> {
    const result = this.#queue.then(() => this.#current(now));
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async #current(now: number): Promise<LocationKeyCertificate> {
    let newest: StoredLocationKey | null = null;
    for (const key of await this.#store.all()) {
      if (key.notAfter + LOCATION_KEY_KEEP_MS <= now) {
        await this.#store.remove(key.keyId);
        this.#pairs.delete(key.keyId);
      } else if (!newest || key.createdAt > newest.createdAt) {
        newest = key;
      }
    }
    // A key from the future (the clock was set back) would be refused by friends as valid
    // for too long: replaced like an old one.
    if (newest && newest.createdAt <= now && now - newest.createdAt < LOCATION_KEY_PERIOD_MS) {
      return certificateOf(newest);
    }
    const made = await generateLocationKey(this.#identity, now);
    const stored: StoredLocationKey = {
      keyId: made.certificate.keyId,
      notAfter: made.certificate.notAfter,
      createdAt: made.createdAt,
      publicKey: base64url(made.certificate.publicKey),
      signature: base64url(made.certificate.signature),
      jwk: await exportLocationKey(made.keyPair),
    };
    await this.#store.save(stored);
    return certificateOf(stored);
  }

  /** The key pair an envelope names, or null when this device does not (or no longer) hold
   * it. */
  async keyPair(keyId: string, now: number): Promise<CryptoKeyPair | null> {
    const cached = this.#pairs.get(keyId);
    if (cached) {
      if (cached.until > now) return cached.pair;
      this.#pairs.delete(keyId);
      return null;
    }
    const stored = (await this.#store.all()).find((key) => key.keyId === keyId);
    if (!stored) return null;
    const until = stored.notAfter + LOCATION_KEY_KEEP_MS;
    if (until <= now) return null;
    const pair = await importLocationKey(stored.jwk);
    this.#pairs.set(keyId, { pair, until });
    return pair;
  }

  /** The identity was deleted on this device: deletes every location key, after whatever
   * is still being made. */
  clear(): Promise<void> {
    const result = this.#queue.then(async () => {
      this.#pairs.clear();
      await this.#store.clear();
    });
    this.#queue = result.catch(() => undefined);
    return result;
  }
}

/** What `FriendLocationKeys.offer` made of a certificate. */
export type OfferResult =
  /** Now the key to encrypt to. */
  | 'accepted'
  /** Valid, but not newer than the one in use. */
  | 'known'
  /** Not a certificate: a field does not decode. */
  | 'malformed'
  | LocationKeyProblem;

interface FriendKey {
  keyId: string;
  notAfter: number;
  key: CryptoKey;
  /** The friend's signing key that certified it. */
  signer: Uint8Array;
}

/**
 * The location key to encrypt to, per friend. Certificates come from the server (`GET
 * /friends`, the `locationKey` message) and count only after they verified against the
 * friend's **pinned** signing key: the server can withhold one, but not make one.
 */
export class FriendLocationKeys {
  readonly #keys = new Map<string, FriendKey>();

  /** Checks a certificate for `friend` (the pinned keys) and keeps it if it is the one that
   * ends last. */
  async offer(
    friend: PublicIdentity,
    certificate: LocationKeyCertificate,
    now: number,
  ): Promise<OfferResult> {
    // It comes from the server, whatever the type says.
    const parsed = parseLocationKeyCertificate(certificate);
    if (!parsed) return 'malformed';
    const { keyId, notAfter } = parsed;
    const current = this.#certified(friend);
    if (current?.keyId === keyId && current.notAfter === notAfter) return 'known';
    let publicKey: Uint8Array;
    let signature: Uint8Array;
    try {
      publicKey = fromBase64url(parsed.publicKey);
      signature = fromBase64url(parsed.signature);
    } catch {
      return 'malformed';
    }
    const checked = await checkLocationKey(friend, { keyId, notAfter, publicKey, signature }, now);
    if (!checked.ok) return checked.problem;
    // Checked again: another certificate may have been accepted meanwhile.
    const latest = this.#certified(friend);
    if (latest && latest.notAfter >= notAfter) return 'known';
    this.#keys.set(friend.identityId, {
      keyId,
      notAfter,
      key: checked.key,
      signer: friend.signingKey,
    });
    return 'accepted';
  }

  /**
   * The key kept for a friend, if the signing key pinned now is the one that certified it.
   * A key certified by an earlier pin is dropped: after a key change nothing is encrypted
   * to what the old key vouched for.
   */
  #certified(friend: PublicIdentity): FriendKey | null {
    const entry = this.#keys.get(friend.identityId);
    if (!entry) return null;
    if (!sameBytes(entry.signer, friend.signingKey)) {
      this.#keys.delete(friend.identityId);
      return null;
    }
    return entry;
  }

  /** The key to encrypt to for a friend now, or null: nothing is sent to them. */
  current(friend: PublicIdentity, now: number): { keyId: string; key: CryptoKey } | null {
    const entry = this.#certified(friend);
    if (!entry) return null;
    if (entry.notAfter <= now) {
      this.#keys.delete(friend.identityId);
      return null;
    }
    return { keyId: entry.keyId, key: entry.key };
  }

  /** When the key in use for a friend ends, or null. */
  notAfter(friend: PublicIdentity): number | null {
    return this.#certified(friend)?.notAfter ?? null;
  }

  forget(friendId: string): void {
    this.#keys.delete(friendId);
  }

  clear(): void {
    this.#keys.clear();
  }
}
