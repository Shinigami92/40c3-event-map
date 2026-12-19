import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  base64url,
  cryptoSupported,
  fingerprint,
  formatFingerprint,
  fromBase64url,
  generateIdentity,
  invitationCommitment,
  loginMessage,
  publicIdentity,
  registerMessage,
  responseCommitment,
  safetyNumber,
  sign,
  strictPoint,
  strictSignature,
  uuidBytes,
  verify,
} from './index.ts';
import { identityFromSeeds } from './test-keys.ts';

const vectors = JSON.parse(
  readFileSync(new URL('../test-vectors/v1.json', import.meta.url), 'utf8'),
) as {
  alice: Record<string, string>;
  bob: Record<string, string>;
  safetyNumber: string;
  auth: Record<string, string>;
  invitation: Record<string, string>;
  ed25519Negative: {
    smallOrderEncodings: string[];
    cases: { description: string; signingKey: string; message: string; signature: string }[];
  };
};
const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const load = (v: Record<string, string>) =>
  identityFromSeeds(v['identityId']!, fromHex(v['signingSeed']!), fromHex(v['encryptionSeed']!));

describe('encoding', () => {
  it('round-trips base64url without padding and rejects other alphabets', () => {
    const bytes = Uint8Array.from({ length: 33 }, (_, i) => i * 7);
    expect(base64url(bytes)).not.toMatch(/[+/=]/);
    expect(fromBase64url(base64url(bytes))).toEqual(bytes);
    expect(() => fromBase64url('a+b')).toThrow();
  });

  it('accepts only canonical lower-case UUIDs', () => {
    expect(uuidBytes('00000000-0000-4000-8000-000000000001').at(-1)).toBe(1);
    expect(() => uuidBytes('00000000-0000-4000-8000-00000000000A')).toThrow();
    expect(() => uuidBytes('nope')).toThrow();
  });
});

describe('test vectors (shared with apps/server)', () => {
  it('reproduces keys, fingerprints and the safety number', async () => {
    const alice = await publicIdentity(await load(vectors.alice));
    const bob = await publicIdentity(await load(vectors.bob));
    expect(base64url(alice.signingKey)).toBe(vectors.alice['signingKey']);
    expect(base64url(alice.encryptionKey)).toBe(vectors.alice['encryptionKey']);
    expect(hex(await fingerprint(alice))).toBe(vectors.alice['fingerprint']);
    expect(hex(await fingerprint(bob))).toBe(vectors.bob['fingerprint']);
    const forward = await safetyNumber(await fingerprint(alice), await fingerprint(bob));
    const backward = await safetyNumber(await fingerprint(bob), await fingerprint(alice));
    expect(forward.join(' ')).toBe(vectors.safetyNumber);
    expect(backward).toEqual(forward);
  });

  it('reproduces the invitation and response commitments', async () => {
    const alice = await publicIdentity(await load(vectors.alice));
    const bob = await publicIdentity(await load(vectors.bob));
    const { token, invitationId } = vectors.invitation as { token: string; invitationId: string };
    const invite = await invitationCommitment(fromHex(token), alice);
    expect(hex(invite)).toBe(vectors.invitation['invitationCommitmentAlice']);
    const response = await responseCommitment(invitationId, bob);
    expect(hex(response)).toBe(vectors.invitation['responseCommitmentBob']);
    // Another token gives an unrelated value, and neither is the fingerprint.
    const other = await invitationCommitment(
      fromHex(token).map((b) => b ^ 1),
      alice,
    );
    expect(hex(other)).not.toBe(hex(invite));
    expect(hex(invite)).not.toBe(vectors.alice['fingerprint']);
    await expect(invitationCommitment(new Uint8Array(31), alice)).rejects.toThrow();
  });

  it('reproduces the signed authentication messages', async () => {
    const keys = await load(vectors.alice);
    const alice = await publicIdentity(keys);
    const nonce = fromBase64url(vectors.auth['nonce']!);
    const origin = vectors.auth['origin']!;
    const register = registerMessage(origin, nonce, alice);
    const login = loginMessage(origin, nonce, alice.identityId);
    expect(hex(register)).toBe(vectors.auth['registerMessage']);
    expect(hex(login)).toBe(vectors.auth['loginMessage']);
    // Ed25519 is deterministic: the same key and message give the same signature.
    expect(base64url(await sign(keys, register))).toBe(vectors.auth['registerSignature']);
    expect(base64url(await sign(keys, login))).toBe(vectors.auth['loginSignature']);
  });
});

describe('strict Ed25519 (docs/CRYPTOGRAPHY.md, "Signature verification")', () => {
  const { cases, smallOrderEncodings } = vectors.ed25519Negative;

  it('rejects every negative vector', async () => {
    for (const { description, signingKey, message, signature } of cases) {
      const result = await verify(
        fromBase64url(signingKey),
        fromHex(message),
        fromBase64url(signature),
      );
      expect(result, description).toBe(false);
    }
  });

  it('refuses small-order and non-canonical points, with either sign bit', () => {
    for (const encoding of smallOrderEncodings) {
      for (const sign of [0, 0x80]) {
        const bytes = fromHex(encoding);
        bytes[31]! |= sign;
        expect(strictPoint(bytes), encoding).toBe(false);
      }
    }
    expect(strictPoint(fromBase64url(vectors.alice['signingKey']!))).toBe(true);
  });

  it('refuses points that are not on the curve, which Web Crypto imports', async () => {
    const y = (value: number) => Uint8Array.from({ length: 32 }, (_, i) => (i ? 0 : value));
    // (y² - 1) / (d·y² + 1) is not a square for these y, a square for the others.
    for (const value of [2, 7, 8, 11, 12, 13, 17])
      expect(strictPoint(y(value)), `${value}`).toBe(false);
    for (const value of [3, 4, 5, 6, 9, 10]) expect(strictPoint(y(value)), `${value}`).toBe(true);
    for (let i = 0; i < 20; i++) {
      const { signingKey } = await publicIdentity(await generateIdentity());
      expect(strictPoint(signingKey)).toBe(true);
    }
  });

  it('accepts real signatures and refuses S ≥ L', async () => {
    const real = fromBase64url(vectors.auth['loginSignature']!);
    expect(strictSignature(real)).toBe(true);
    expect(strictSignature(fromBase64url(cases[0]!.signature))).toBe(false);
  });

  it('come from the generator in test-vectors/', () => {
    const script = fileURLToPath(new URL('../test-vectors/ed25519-negative.ts', import.meta.url));
    const output = execFileSync(process.execPath, [script], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(JSON.parse(output.toString())).toEqual({ smallOrderEncodings, cases });
    // The generator does its curve arithmetic in BigInt: 4–7 s on an 8-core machine.
  }, 30_000);
});

describe('identities', () => {
  it('are supported here and get fresh keys and IDs', async () => {
    expect(await cryptoSupported()).toBe(true);
    const [a, b] = await Promise.all([generateIdentity(), generateIdentity()]);
    expect(a.identityId).not.toBe(b.identityId);
    const [pa, pb] = await Promise.all([publicIdentity(a), publicIdentity(b)]);
    expect(pa.signingKey).not.toEqual(pb.signingKey);
    expect(formatFingerprint(await fingerprint(pa))).toMatch(/^([A-Z2-7]{4} ){12}[A-Z2-7]{4}$/);
  });

  it('sign so that only the exact message verifies, and only with their key', async () => {
    const keys = await generateIdentity();
    const other = await publicIdentity(await generateIdentity());
    const own = await publicIdentity(keys);
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const message = loginMessage('https://a.example', nonce, keys.identityId);
    const signature = await sign(keys, message);
    expect(await verify(own.signingKey, message, signature)).toBe(true);
    expect(await verify(other.signingKey, message, signature)).toBe(false);
    const elsewhere = loginMessage('https://b.example', nonce, keys.identityId);
    expect(await verify(own.signingKey, elsewhere, signature)).toBe(false);
    // A login signature is never a valid registration signature (different context).
    expect(
      await verify(own.signingKey, registerMessage('https://a.example', nonce, own), signature),
    ).toBe(false);
  });

  it('change the fingerprint when any key or the ID changes', async () => {
    const keys = await generateIdentity();
    const identity = await publicIdentity(keys);
    const base = hex(await fingerprint(identity));
    const flipped = new Uint8Array(identity.encryptionKey);
    flipped[0]! ^= 1;
    expect(hex(await fingerprint({ ...identity, encryptionKey: flipped }))).not.toBe(base);
    expect(hex(await fingerprint({ ...identity, identityId: crypto.randomUUID() }))).not.toBe(base);
  });
});
