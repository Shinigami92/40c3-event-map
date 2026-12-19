import { Aes128Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from '@hpke/core';
import { buffer } from './encoding.ts';

/*
 * Public-key encryption: HPKE (RFC 9180) in Base mode with DHKEM(X25519, HKDF-SHA256),
 * HKDF-SHA256 and AES-128-GCM (0x0020 / 0x0001 / 0x0001), from `@hpke/core` at a pinned
 * version (docs/CRYPTOGRAPHY.md, "Primitives"). Every operation of that suite goes to Web
 * Crypto; the library's JavaScript curve code belongs to other suites and is not imported.
 *
 * Base mode says nothing about who sealed: callers sign inside the sealed part.
 */

/** The encapsulated key in front of every ciphertext. */
export const HPKE_ENC_BYTES = 32;
/** The AES-GCM tag. */
export const HPKE_TAG_BYTES = 16;
/** What sealing adds to the plaintext. */
export const HPKE_OVERHEAD_BYTES = HPKE_ENC_BYTES + HPKE_TAG_BYTES;

let cached: CipherSuite | null = null;
const suite = () =>
  (cached ??= new CipherSuite({
    kem: new DhkemX25519HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes128Gcm(),
  }));

/**
 * Whether an X25519 agreement gives a secret that is not all zero (RFC 7748 §6.1, RFC 9180
 * §7.1.4). Every low-order point gives zero with every private key. The library leaves this
 * to Web Crypto, which is specified to fail and does in every engine measured
 * (docs/HARDENING.md, "X25519 across engines"); checked here too, so that it does not rest
 * on the engine.
 */
async function agrees(privateKey: CryptoKey, publicKey: CryptoKey): Promise<boolean> {
  try {
    const secret = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'X25519', public: publicKey }, privateKey, 256),
    );
    return secret.some((byte) => byte !== 0);
  } catch {
    return false;
  }
}

/**
 * An X25519 public key to encrypt to, or null for one that must not be used: refused by Web
 * Crypto (as anything but 32 bytes is), or of low order.
 */
export async function importEncryptionKey(key: Uint8Array): Promise<CryptoKey | null> {
  try {
    const own = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const theirs = await crypto.subtle.importKey('raw', buffer(key), { name: 'X25519' }, true, []);
    return (await agrees(own.privateKey, theirs)) ? theirs : null;
  } catch {
    return null;
  }
}

/** Whether the encryption key is one to encrypt to (see `importEncryptionKey`). */
export async function usableEncryptionKey(key: Uint8Array): Promise<boolean> {
  return (await importEncryptionKey(key)) !== null;
}

/**
 * Seals with a chosen ephemeral key. Only for test vectors (`test-keys.ts`): everything else
 * goes through `hpkeSeal`, which lets the library draw a fresh one.
 */
export async function sealWithEphemeral(
  recipient: CryptoKey,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  ephemeralSeed?: Uint8Array,
): Promise<Uint8Array> {
  const { enc, ct } = await suite().seal(
    {
      recipientPublicKey: recipient,
      info: buffer(info),
      ...(ephemeralSeed ? { ekm: buffer(ephemeralSeed) } : {}),
    },
    buffer(plaintext),
    buffer(aad),
  );
  if (enc.byteLength !== HPKE_ENC_BYTES || ct.byteLength !== plaintext.length + HPKE_TAG_BYTES) {
    throw new Error('unexpected HPKE output length');
  }
  const out = new Uint8Array(HPKE_ENC_BYTES + ct.byteLength);
  out.set(new Uint8Array(enc), 0);
  out.set(new Uint8Array(ct), HPKE_ENC_BYTES);
  return out;
}

/**
 * `enc (32) || ciphertext`, sealed to `recipient` (from `importEncryptionKey`) with a fresh
 * ephemeral key.
 */
export function hpkeSeal(
  recipient: CryptoKey,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  return sealWithEphemeral(recipient, info, aad, plaintext);
}

/**
 * Opens what `hpkeSeal` made, or null. `recipient` is the key pair: with it the library
 * exports the public key only, so the private key can be non-extractable.
 */
export async function hpkeOpen(
  recipient: CryptoKeyPair,
  info: Uint8Array,
  aad: Uint8Array,
  sealed: Uint8Array,
): Promise<Uint8Array | null> {
  if (sealed.length < HPKE_OVERHEAD_BYTES) return null;
  const enc = sealed.subarray(0, HPKE_ENC_BYTES);
  try {
    const ephemeral = await crypto.subtle.importKey(
      'raw',
      buffer(enc),
      { name: 'X25519' },
      true,
      [],
    );
    if (!(await agrees(recipient.privateKey, ephemeral))) return null;
    const plaintext = await suite().open(
      { recipientKey: recipient, enc: buffer(enc), info: buffer(info) },
      buffer(sealed.subarray(HPKE_ENC_BYTES)),
      buffer(aad),
    );
    return new Uint8Array(plaintext);
  } catch {
    return null;
  }
}
