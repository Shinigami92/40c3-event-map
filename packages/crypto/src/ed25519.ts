/*
 * Strict Ed25519 checks that do not depend on the browser (docs/CRYPTOGRAPHY.md, "Signature
 * verification"). Web Crypto verification differs between engines: Chromium and WebKit
 * accept signatures under small-order public keys, which verify for any message, while the
 * server (ed25519-dalek `verify_strict`) and Node reject them. These checks run before Web
 * Crypto, so every client accepts exactly what the server accepts.
 */

/** The group order L, little-endian. */
const L = Uint8Array.from([
  0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10,
]);

/** The field prime p = 2^255 - 19, little-endian. */
const P = Uint8Array.from([0xed, ...Array<number>(30).fill(0xff), 0x7f]);

/**
 * Encodings of the eight small-order points with the sign bit cleared, including the
 * non-canonical ones (y = p, y = p + 1). Derived in `test-vectors/ed25519-negative.ts`; the
 * same list as libsodium's.
 */
const SMALL_ORDER = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
];

/** a < b for 32-byte little-endian numbers. */
function less(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 31; i >= 0; i--) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  }
  return false;
}

/**
 * Whether 32 bytes are a canonical encoding (y < p) of a point that is not of small order.
 * It does not check that y is on the curve; Web Crypto refuses such keys.
 */
export function strictPoint(encoding: Uint8Array): boolean {
  if (encoding.length !== 32) return false;
  const y = Uint8Array.from(encoding);
  y[31]! &= 0x7f;
  if (!less(y, P)) return false;
  const hex = Array.from(y, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return !SMALL_ORDER.includes(hex);
}

/** Whether a signature is strictly well-formed: R a strict point, S < L. */
export function strictSignature(signature: Uint8Array): boolean {
  return (
    signature.length === 64 &&
    strictPoint(signature.subarray(0, 32)) &&
    less(signature.subarray(32), L)
  );
}
