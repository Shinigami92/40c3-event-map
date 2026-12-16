/**
 * Derives the Ed25519 negative test vectors in `v1.json` ("ed25519Negative"): signatures
 * that some Ed25519 implementations accept and the server's strict verification rejects
 * (docs/CRYPTOGRAPHY.md, "Signature verification"). Plain RFC 8032 arithmetic in BigInt,
 * independent of the code under test, so a reviewer can check how each vector was made.
 *
 *   node packages/crypto/test-vectors/ed25519-negative.ts   # prints the JSON
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const p = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const d = (-121665n * inverse(121666n)) % p;
const SQRT_M1 = power(2n, (p - 1n) / 4n);

function mod(a: bigint, m = p): bigint {
  const r = a % m;
  return r < 0n ? r + m : r;
}
function power(base: bigint, exponent: bigint, m = p): bigint {
  let result = 1n;
  base = mod(base, m);
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % m;
    base = (base * base) % m;
    exponent >>= 1n;
  }
  return result;
}
function inverse(a: bigint): bigint {
  return power(a, p - 2n);
}

type Point = readonly [x: bigint, y: bigint];
const IDENTITY: Point = [0n, 1n];

function add([x1, y1]: Point, [x2, y2]: Point): Point {
  const t = (d * x1 * x2 * y1 * y2) % p;
  return [mod((x1 * y2 + x2 * y1) * inverse(1n + t)), mod((y1 * y2 + x1 * x2) * inverse(1n - t))];
}
function multiply(point: Point, scalar: bigint): Point {
  let result = IDENTITY;
  let addend = point;
  while (scalar > 0n) {
    if (scalar & 1n) result = add(result, addend);
    addend = add(addend, addend);
    scalar >>= 1n;
  }
  return result;
}
const negate = ([x, y]: Point): Point => [mod(-x), y];
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];

function xFor(y: bigint, sign: number): bigint | null {
  const u = mod(y * y - 1n);
  const v = mod(d * y * y + 1n);
  let x = mod(u * power(v, 3n) * power(u * power(v, 7n), (p - 5n) / 8n));
  if (mod(v * x * x) !== u) {
    if (mod(v * x * x) !== mod(-u)) return null;
    x = mod(x * SQRT_M1);
  }
  if (x === 0n && sign === 1) return null;
  return Number(x & 1n) === sign ? x : mod(-x);
}

function littleEndian(value: bigint, length = 32): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = Number((value >> BigInt(8 * i)) & 0xffn);
  return bytes;
}
function fromLittleEndian(bytes: Uint8Array): bigint {
  return bytes.reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
}
/** Canonical encoding: y, with the sign of x in the top bit. */
function encode([x, y]: Point): Uint8Array {
  const bytes = littleEndian(y);
  bytes[31]! |= Number(x & 1n) << 7;
  return bytes;
}
/** Accepts non-canonical y (y ≥ p), as lenient implementations do. */
function decode(bytes: Uint8Array): Point {
  const sign = bytes[31]! >> 7;
  const y = fromLittleEndian(bytes) & ((1n << 255n) - 1n);
  const x = xFor(mod(y), sign);
  if (x === null) throw new Error('not a point');
  return [x, mod(y)];
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const fromHex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
const challenge = (r: Uint8Array, a: Uint8Array, message: Uint8Array) =>
  mod(
    fromLittleEndian(
      createHash('sha512')
        .update(concat(r, a, message))
        .digest(),
    ),
    L,
  );

const B: Point = [xFor(mod(4n * inverse(5n)), 0)!, mod(4n * inverse(5n))];

// A point of order 8 (its multiples are all the small-order points).
const T8 = (() => {
  for (let y = 2n; ; y++) {
    const x = xFor(y, 0);
    if (x === null) continue;
    const t = multiply([x, y], L);
    if (!same(multiply(t, 4n), IDENTITY)) return t;
  }
})();

// ------------------------------------------------------------------ the vectors

const vectors = JSON.parse(readFileSync(new URL('v1.json', import.meta.url), 'utf8')) as {
  alice: Record<string, string>;
  auth: Record<string, string>;
};
const aliceKey = Buffer.from(vectors.alice['signingKey']!, 'base64url');
const loginMessage = fromHex(vectors.auth['loginMessage']!);
const loginSignature = Buffer.from(vectors.auth['loginSignature']!, 'base64url');
const [R, S] = [loginSignature.subarray(0, 32), fromLittleEndian(loginSignature.subarray(32))];

// Sanity: the reference arithmetic verifies Alice's real signature.
if (
  !same(
    multiply(B, S),
    add(decode(R), multiply(decode(aliceKey), challenge(R, aliceKey, loginMessage))),
  )
) {
  throw new Error('reference arithmetic is wrong');
}

/** Alice signs with a nonce point that has a small-order component added (RFC 8032 §5.1.6
 * with R = [r]B + T): only a verifier that multiplies by the cofactor accepts it. */
function mixedOrderSignature(message: Uint8Array): Uint8Array {
  const h = createHash('sha512').update(fromHex(vectors.alice['signingSeed']!)).digest();
  const clamped = Uint8Array.from(h.subarray(0, 32));
  clamped[0]! &= 248;
  clamped[31]! &= 127;
  clamped[31]! |= 64;
  const a = fromLittleEndian(clamped);
  if (!same(encodeBack(multiply(B, a)), decode(aliceKey))) throw new Error('wrong secret');
  const r = mod(fromLittleEndian(createHash('sha512').update(message).digest()), L);
  const nonce = encode(add(multiply(B, r), T8));
  const s = mod(r + challenge(nonce, aliceKey, message) * a, L);
  return concat(nonce, littleEndian(s));
}
const encodeBack = (point: Point) => decode(encode(point));

/** A message for which R = [j]A with small-order A satisfies [0]B = R + [k]A. */
function smallOrderForgery(key: Point, keyBytes: Uint8Array) {
  for (let counter = 0; ; counter++) {
    const message = new TextEncoder().encode(`event-map/test/ed25519-negative/${counter}`);
    for (let j = 0n; j < 8n; j++) {
      const r = multiply(key, j);
      const rBytes = encode(r);
      if (same(add(r, multiply(key, challenge(rBytes, keyBytes, message))), IDENTITY)) {
        return { message, signature: concat(rBytes, littleEndian(0n)) };
      }
    }
  }
}

const identityKey = encode(IDENTITY);
const forgedForIdentity = smallOrderForgery(IDENTITY, identityKey);
const order8Key = encode(T8);
const forgedForOrder8 = smallOrderForgery(T8, order8Key);
// y = 1 written as p + 1: the same identity point, a non-canonical encoding.
const nonCanonicalIdentity = littleEndian(p + 1n);
const forgedNonCanonical = smallOrderForgery(IDENTITY, nonCanonicalIdentity);

const cases = [
  {
    description: 'S + L instead of S (non-canonical scalar, malleable): Alice login signature',
    key: aliceKey,
    message: loginMessage,
    signature: concat(R, littleEndian(S + L)),
  },
  {
    description: 'R = [r]B + T, T of order 8 (mixed-order R): passes only cofactored verification',
    key: aliceKey,
    message: loginMessage,
    signature: mixedOrderSignature(loginMessage),
  },
  {
    description: 'key is the identity point, R small-order, S = 0: any message verifies',
    key: identityKey,
    ...forgedForIdentity,
  },
  {
    description: 'key of order 8, R small-order, S = 0',
    key: order8Key,
    ...forgedForOrder8,
  },
  {
    description: 'key is the identity point encoded non-canonically (y = p + 1), S = 0',
    key: nonCanonicalIdentity,
    ...forgedNonCanonical,
  },
];

// The cofactorless equation holds for all but the mixed-order R: lenient verifiers accept them.
for (const { key, message, signature } of cases) {
  const r = signature.subarray(0, 32);
  const s = fromLittleEndian(signature.subarray(32));
  const holds = same(
    multiply(B, s),
    add(decode(r), multiply(decode(key), challenge(r, key, message))),
  );
  const cofactored = same(
    multiply(multiply(B, s), 8n),
    multiply(add(decode(r), multiply(decode(key), challenge(r, key, message))), 8n),
  );
  if (!cofactored) throw new Error('vector does not satisfy even the cofactored equation');
  process.stderr.write(`cofactorless ${holds ? 'holds' : 'fails'}\n`);
}

const smallOrder = [...Array(8).keys()].map((j) => multiply(T8, BigInt(j)));
console.log(
  JSON.stringify(
    {
      smallOrderEncodings: [
        ...new Set([
          ...smallOrder.map((point) => hex(encode(point).map((b, i) => (i === 31 ? b & 0x7f : b)))),
          hex(littleEndian(p)),
          hex(littleEndian(p + 1n)),
        ]),
      ].sort(),
      cases: cases.map(({ description, key, message, signature }) => ({
        description,
        signingKey: base64url(key),
        message: hex(message),
        signature: base64url(signature),
      })),
    },
    null,
    2,
  ),
);
