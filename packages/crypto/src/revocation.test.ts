import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  REVOCATION_PREFIX,
  base64url,
  createRevocation,
  decodeRevocation,
  encodeRevocation,
  fromBase64url,
  generateIdentity,
  lockSigningKey,
  publicIdentity,
  revocationMessage,
  verifyRevocation,
  type PublicIdentity,
} from './index.ts';
import { identityFromSeeds } from './test-keys.ts';

/*
 * Revocation certificates (docs/CRYPTOGRAPHY.md, "Revoking an identity") against the shared
 * test vectors.
 */

interface EncodedIdentity {
  identityId: string;
  signingKey: string;
  encryptionKey: string;
}
const vectors = JSON.parse(
  readFileSync(new URL('../test-vectors/v1.json', import.meta.url), 'utf8'),
) as {
  alice: Record<string, string>;
  bob: Record<string, string>;
  revocation: { message: string; signature: string; certificate: string };
  revocationNegative: {
    cases: { description: string; identity: EncodedIdentity; signature: string }[];
  };
};
const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const load = (v: Record<string, string>) =>
  identityFromSeeds(v['identityId']!, fromHex(v['signingSeed']!), fromHex(v['encryptionSeed']!));
const decoded = (identity: EncodedIdentity): PublicIdentity => ({
  identityId: identity.identityId,
  signingKey: fromBase64url(identity.signingKey),
  encryptionKey: fromBase64url(identity.encryptionKey),
});
const { revocation } = vectors;

describe('revocation certificate', () => {
  it('reproduces the vector', async () => {
    const alice = await load(vectors.alice);
    const identity = await publicIdentity(alice);
    expect(hex(revocationMessage(identity))).toBe(revocation.message);
    const certificate = await createRevocation(alice);
    expect(base64url(certificate.signature)).toBe(revocation.signature);
    expect(encodeRevocation(certificate)).toBe(revocation.certificate);
    expect(await verifyRevocation(identity, fromBase64url(revocation.signature))).toBe(true);
  });

  it('refuses every negative vector', async () => {
    expect(vectors.revocationNegative.cases.length).toBeGreaterThanOrEqual(7);
    for (const negative of vectors.revocationNegative.cases) {
      const valid = await verifyRevocation(
        decoded(negative.identity),
        fromBase64url(negative.signature),
      );
      expect(valid, negative.description).toBe(false);
    }
  });

  it('refuses signatures and keys of another length', async () => {
    const identity = await publicIdentity(await load(vectors.alice));
    const signature = fromBase64url(revocation.signature);
    expect(await verifyRevocation(identity, signature.slice(0, 63))).toBe(false);
    expect(await verifyRevocation(identity, new Uint8Array(65))).toBe(false);
    const short = { ...identity, encryptionKey: identity.encryptionKey.slice(1) };
    expect(await verifyRevocation(short, signature)).toBe(false);
  });

  it('is made with a signing key that cannot be exported', async () => {
    const keys = await lockSigningKey(await generateIdentity());
    expect(keys.signing.privateKey.extractable).toBe(false);
    const certificate = await createRevocation(keys);
    expect(await verifyRevocation(await publicIdentity(keys), certificate.signature)).toBe(true);
  });

  it('is read back from text, whatever surrounds or wraps it', async () => {
    const text = revocation.certificate;
    const read = await decodeRevocation(text);
    expect(read?.identity.identityId).toBe(vectors.alice['identityId']);
    expect(base64url(read!.identity.signingKey)).toBe(vectors.alice['signingKey']);
    expect(base64url(read!.identity.encryptionKey)).toBe(vectors.alice['encryptionKey']);
    expect(base64url(read!.signature)).toBe(revocation.signature);
    // As saved in a file with an explanation, wrapped by a mail program, with more after it.
    const wrapped = text.replace(/(.{40})/g, '$1\r\n  ');
    const file = `Revocation code\nKeep it safe.\n\n${wrapped}\n\nSaved 2026-12-27`;
    expect(base64url((await decodeRevocation(file))!.signature)).toBe(revocation.signature);
  });

  it('reads nothing from text that holds no valid certificate', async () => {
    const text = revocation.certificate;
    const code = text.slice(REVOCATION_PREFIX.length);
    const flipped = code.slice(0, 100) + (code[100] === 'A' ? 'B' : 'A') + code.slice(101);
    const refused = [
      '',
      'no code here',
      code,
      // As many characters as the prefix is long, less one, and then a valid code.
      `${'x'.repeat(REVOCATION_PREFIX.length - 1)}${code}`,
      `event-map-revoke-v2:${code}`,
      text.slice(0, -1),
      `${REVOCATION_PREFIX}${code.slice(0, 100)}=${code.slice(101)}`,
      // One character changed: in a key or in the signature, the signature no longer fits.
      REVOCATION_PREFIX + flipped,
      `${REVOCATION_PREFIX}${'A'.repeat(192)}`,
    ];
    for (const candidate of refused) {
      expect(await decodeRevocation(candidate), candidate.slice(0, 40)).toBeNull();
    }
  });
});
