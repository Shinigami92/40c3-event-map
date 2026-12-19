import { concat, context, u64, uuidBytes } from './encoding.ts';
import { importEncryptionKey } from './hpke.ts';
import { sign, verify, type IdentityKeys, type PublicIdentity } from './identity.ts';

/*
 * Location keys (docs/CRYPTOGRAPHY.md, "Location keys"): short-lived X25519 keys that
 * positions and profiles are encrypted to, so that a stolen private key reveals only a
 * limited period. The identity's signing key certifies each one.
 */

/** A device makes a new location key this often. */
export const LOCATION_KEY_PERIOD_MS = 12 * 60 * 60 * 1000;
/** `notAfter` is this long after creation: one hour of overlap with the next key. */
export const LOCATION_KEY_LIFETIME_MS = 13 * 60 * 60 * 1000;
/** A certificate whose `notAfter` is further ahead than this is refused: the lifetime plus
 * clock differences. */
export const LOCATION_KEY_MAX_AHEAD_MS = LOCATION_KEY_LIFETIME_MS + 5 * 60 * 1000;

export interface LocationKeyCertificate {
  /** A random UUIDv4. */
  keyId: string;
  /** Senders stop using the key at this time (ms since epoch). */
  notAfter: number;
  /** X25519, 32 bytes. */
  publicKey: Uint8Array;
  /** Ed25519 signature of the owner over `locationKeyCertBytes`. */
  signature: Uint8Array;
}

/**
 * `"event-map/location-key/v1" 0x00 || identityId (16) || keyId (16) || notAfter (8)
 *  || locationKey (32)`
 */
export function locationKeyCertBytes(
  identityId: string,
  certificate: Pick<LocationKeyCertificate, 'keyId' | 'notAfter' | 'publicKey'>,
): Uint8Array {
  if (certificate.publicKey.length !== 32) throw new Error('location keys are 32 bytes');
  return concat(
    context('event-map/location-key/v1'),
    uuidBytes(identityId),
    uuidBytes(certificate.keyId),
    u64(certificate.notAfter),
    certificate.publicKey,
  );
}

/** Certifies `keyPair` as a location key of `owner` until `notAfter`. */
export async function certifyLocationKey(
  owner: IdentityKeys,
  keyId: string,
  notAfter: number,
  keyPair: CryptoKeyPair,
): Promise<LocationKeyCertificate> {
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const unsigned = { keyId, notAfter, publicKey };
  const signature = await sign(owner, locationKeyCertBytes(owner.identityId, unsigned));
  return { ...unsigned, signature };
}

export interface NewLocationKey {
  certificate: LocationKeyCertificate;
  /** Extractable, because it is stored as a JWK (docs/CRYPTOGRAPHY.md, "Storage on the
   * device"). */
  keyPair: CryptoKeyPair;
  createdAt: number;
}

/** A fresh location key for `owner`, valid for 13 hours from `now`. */
export async function generateLocationKey(
  owner: IdentityKeys,
  now: number,
): Promise<NewLocationKey> {
  const keyPair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const certificate = await certifyLocationKey(
    owner,
    crypto.randomUUID(),
    now + LOCATION_KEY_LIFETIME_MS,
    keyPair,
  );
  return { certificate, keyPair, createdAt: now };
}

export type LocationKeyProblem =
  /** Not signed by the owner's pinned signing key. */
  | 'signature'
  /** `notAfter` has passed. */
  | 'expired'
  /** `notAfter` is further ahead than a certificate may reach. */
  | 'too-long'
  /** Not a key to encrypt to (low order, or refused by Web Crypto). */
  | 'unusable';

/**
 * What a sender checks before it encrypts to a friend's location key: the signature of the
 * **pinned** signing key, `notAfter` in the future but no further than a certificate may
 * reach, and a key that gives no all-zero agreement. Returns the key to encrypt to.
 */
export async function checkLocationKey(
  owner: PublicIdentity,
  certificate: LocationKeyCertificate,
  now: number,
): Promise<{ ok: true; key: CryptoKey } | { ok: false; problem: LocationKeyProblem }> {
  if (
    !Number.isSafeInteger(certificate.notAfter) ||
    certificate.publicKey.length !== 32 ||
    !(await verify(
      owner.signingKey,
      locationKeyCertBytes(owner.identityId, certificate),
      certificate.signature,
    ))
  ) {
    return { ok: false, problem: 'signature' };
  }
  if (certificate.notAfter <= now) return { ok: false, problem: 'expired' };
  if (certificate.notAfter - now > LOCATION_KEY_MAX_AHEAD_MS) {
    return { ok: false, problem: 'too-long' };
  }
  const key = await importEncryptionKey(certificate.publicKey);
  return key ? { ok: true, key } : { ok: false, problem: 'unusable' };
}

/**
 * The private key as it is stored: a JWK, which holds the public key too. Safari on iOS
 * reads X25519 `CryptoKey`s back from IndexedDB as `null`.
 */
export function exportLocationKey(keyPair: CryptoKeyPair): Promise<JsonWebKey> {
  return crypto.subtle.exportKey('jwk', keyPair.privateKey);
}

/** The key pair from its stored JWK. In memory the private key is not extractable. */
export async function importLocationKey(jwk: JsonWebKey): Promise<CryptoKeyPair> {
  const { d: _private, ...publicJwk } = jwk;
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.importKey('jwk', jwk, { name: 'X25519' }, false, ['deriveBits']),
    crypto.subtle.importKey('jwk', { ...publicJwk, key_ops: [] }, { name: 'X25519' }, true, []),
  ]);
  return { privateKey, publicKey };
}

/** The raw public key of a stored location key. */
export async function locationPublicKey(keyPair: CryptoKeyPair): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
}
