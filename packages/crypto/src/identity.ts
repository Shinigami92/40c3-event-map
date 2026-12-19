import { strictPoint, strictSignature } from './ed25519.ts';
import { base64url, buffer, concat, context, sha256, sha512, uuidBytes } from './encoding.ts';

/*
 * Identity keys, public bundle, fingerprint and safety number (docs/CRYPTOGRAPHY.md,
 * "Identity and keys", "Link or short code").
 */

export interface IdentityKeys {
  identityId: string;
  /** Ed25519. */
  signing: CryptoKeyPair;
  /** X25519. */
  encryption: CryptoKeyPair;
}

export interface PublicIdentity {
  identityId: string;
  /** Raw 32-byte public keys. */
  signingKey: Uint8Array;
  encryptionKey: Uint8Array;
}

/** Whether this browser has the Web Crypto primitives the protocol needs. */
export async function cryptoSupported(): Promise<boolean> {
  try {
    if (!globalThis.crypto?.subtle || typeof crypto.randomUUID !== 'function') return false;
    await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits']);
    return true;
  } catch {
    return false;
  }
}

/**
 * New identity: random ID and fresh key pairs. The private signing key is not extractable: a
 * script in the page can use it while it runs but not take it away. The X25519 key stays
 * extractable, because iOS keeps it only as a JWK (docs/CRYPTOGRAPHY.md, "Storage on the
 * device").
 */
export async function generateIdentity(): Promise<IdentityKeys> {
  const [signing, encryption] = await Promise.all([
    crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']),
    crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']),
  ]);
  return {
    identityId: crypto.randomUUID(),
    signing: signing as CryptoKeyPair,
    encryption: encryption as CryptoKeyPair,
  };
}

/**
 * The identity with its signing key made non-extractable, for identities created while it
 * was extractable. The same key: only the copy that can be exported is replaced.
 */
export async function lockSigningKey<T extends IdentityKeys>(keys: T): Promise<T> {
  if (!keys.signing.privateKey.extractable) return keys;
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keys.signing.privateKey);
  const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, [
    'sign',
  ]);
  return { ...keys, signing: { privateKey, publicKey: keys.signing.publicKey } };
}

export async function publicIdentity(keys: IdentityKeys): Promise<PublicIdentity> {
  const [signingKey, encryptionKey] = await Promise.all([
    crypto.subtle.exportKey('raw', keys.signing.publicKey),
    crypto.subtle.exportKey('raw', keys.encryption.publicKey),
  ]);
  return {
    identityId: keys.identityId,
    signingKey: new Uint8Array(signingKey),
    encryptionKey: new Uint8Array(encryptionKey),
  };
}

/** `"event-map/identity/v1" 0x00 || identityId (16) || signingKey (32) || encryptionKey (32)` */
export function identityBundle(identity: PublicIdentity): Uint8Array {
  if (identity.signingKey.length !== 32 || identity.encryptionKey.length !== 32) {
    throw new Error('public keys must be 32 bytes');
  }
  return concat(
    context('event-map/identity/v1'),
    uuidBytes(identity.identityId),
    identity.signingKey,
    identity.encryptionKey,
  );
}

export const fingerprint = (identity: PublicIdentity) => sha256(identityBundle(identity));

/*
 * What invitation QR codes and links carry instead of the fingerprint (docs/CRYPTOGRAPHY.md,
 * "Friend connections"). The other side checks the identity bundle the server returns
 * against it, as it would against the fingerprint, but the value differs for every
 * invitation, so two invitations of one identity cannot be linked.
 */

/** `SHA-256("event-map/invitation/v1" 0x00 || token (32) || identityBundle)` */
export async function invitationCommitment(token: Uint8Array, identity: PublicIdentity) {
  if (token.length !== 32) throw new Error('invitation tokens are 32 bytes');
  return sha256(concat(context('event-map/invitation/v1'), token, identityBundle(identity)));
}

/** `SHA-256("event-map/invitation-response/v1" 0x00 || invitationId (16) || identityBundle)` */
export async function responseCommitment(invitationId: string, identity: PublicIdentity) {
  return sha256(
    concat(
      context('event-map/invitation-response/v1'),
      uuidBytes(invitationId),
      identityBundle(identity),
    ),
  );
}

/** A fingerprint for people to read: 13 groups of 4 base32 characters (260 bits shown). */
export function formatFingerprint(fp: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of fp) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join(' ');
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/**
 * The safety number two friends compare in person: 12 groups of 5 digits, the same on both
 * sides (the fingerprints are sorted first).
 */
export async function safetyNumber(fpA: Uint8Array, fpB: Uint8Array): Promise<string[]> {
  const [low, high] = compare(fpA, fpB) <= 0 ? [fpA, fpB] : [fpB, fpA];
  const hash = await sha512(concat(context('event-map/safety-number/v1'), low, high));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let chunk = 0n;
    for (let j = 0; j < 5; j++) chunk = (chunk << 8n) | BigInt(hash[i * 5 + j]!);
    groups.push((chunk % 100000n).toString().padStart(5, '0'));
  }
  return groups;
}

export async function sign(keys: IdentityKeys, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.sign({ name: 'Ed25519' }, keys.signing.privateKey, buffer(message)),
  );
}

/**
 * Strict Ed25519 verification, the same on every engine and on the server: small-order or
 * non-canonical keys and nonces and a non-canonical S are refused before Web Crypto sees
 * them (`ed25519.ts`).
 */
export async function verify(
  signingKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  if (!strictPoint(signingKey) || !strictSignature(signature)) return false;
  const key = await crypto.subtle.importKey('raw', buffer(signingKey), { name: 'Ed25519' }, false, [
    'verify',
  ]);
  return crypto.subtle.verify({ name: 'Ed25519' }, key, buffer(signature), buffer(message));
}

/** JSON-friendly public identity, as the server and QR codes carry it. */
export const encodePublicIdentity = (identity: PublicIdentity) => ({
  identityId: identity.identityId,
  signingKey: base64url(identity.signingKey),
  encryptionKey: base64url(identity.encryptionKey),
});
