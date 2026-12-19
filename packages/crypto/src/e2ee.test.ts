import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCATION_CIPHERTEXT_BYTES,
  LOCATION_HEADER_BYTES,
  LOCATION_KEY_LIFETIME_MS,
  LOCATION_KEY_MAX_AHEAD_MS,
  LOCATION_PAYLOAD_BYTES,
  base64url,
  certifyLocationKey,
  checkLocationKey,
  concat,
  decodeLocationPayload,
  encodeLocationPayload,
  exportLocationKey,
  fingerprint,
  fromBase64url,
  generateIdentity,
  generateLocationKey,
  hpkeOpen,
  hpkeSeal,
  importEncryptionKey,
  importLocationKey,
  inVenue,
  locationHeader,
  locationKeyCertBytes,
  openLocation,
  publicIdentity,
  sealLocation,
  sign,
  usableEncryptionKey,
  type LocationHeader,
  type LocationKeyCertificate,
  type LocationPayload,
  type OpenFailure,
} from './index.ts';
import {
  identityFromSeeds,
  sealLocationWithEphemeral,
  sealWithEphemeral,
  x25519FromSeed,
} from './test-keys.ts';

/*
 * The end-to-end encryption (docs/CRYPTOGRAPHY.md, "Location keys", "Location envelope")
 * against the shared test vectors, which `apps/server/tests/vectors.rs` checks with other
 * implementations.
 */

interface CertificateCase {
  description: string;
  expect: string;
  notAfter: number;
  publicKey: string;
  signature: string;
}
const vectors = JSON.parse(
  readFileSync(new URL('../test-vectors/v1.json', import.meta.url), 'utf8'),
) as {
  alice: Record<string, string>;
  bob: Record<string, string>;
  hpke: Record<string, string>;
  locationKey: {
    keyId: string;
    seed: string;
    publicKey: string;
    notAfter: number;
    checkedAt: number;
    certificate: string;
    signature: string;
  };
  location: Omit<LocationHeader, 'senderFingerprint' | 'recipientFingerprint'> & {
    payload: Omit<LocationPayload, 'timestamp' | 'sequence' | 'sessionId'>;
    header: string;
    payloadBytes: string;
    signature: string;
    ephemeralSeed: string;
    ciphertext: string;
  };
  locationNegative: {
    lowOrderKeys: string[];
    certificates: CertificateCase[];
    envelopes: { description: string; expect: OpenFailure; ciphertext: string }[];
  };
};
const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const load = (v: Record<string, string>) =>
  identityFromSeeds(v['identityId']!, fromHex(v['signingSeed']!), fromHex(v['encryptionSeed']!));
const text = (value: string) => new TextEncoder().encode(value);

/** Alice, Bob, Bob's location key and the header and payload of the `location` vector. */
async function fixture() {
  const [alice, bob] = await Promise.all([load(vectors.alice), load(vectors.bob)]);
  const [alicePublic, bobPublic] = await Promise.all([publicIdentity(alice), publicIdentity(bob)]);
  const keyPair = await x25519FromSeed(fromHex(vectors.locationKey.seed));
  const v = vectors.location;
  const header: LocationHeader = {
    protocolVersion: v.protocolVersion,
    senderId: v.senderId,
    recipientId: v.recipientId,
    sessionId: v.sessionId,
    sequence: v.sequence,
    timestamp: v.timestamp,
    retainUntil: v.retainUntil,
    keyId: v.keyId,
    senderFingerprint: await fingerprint(alicePublic),
    recipientFingerprint: await fingerprint(bobPublic),
  };
  const payload: LocationPayload = {
    ...v.payload,
    timestamp: v.timestamp,
    sequence: v.sequence,
    sessionId: v.sessionId,
  };
  const certificate: LocationKeyCertificate = {
    keyId: vectors.locationKey.keyId,
    notAfter: vectors.locationKey.notAfter,
    publicKey: fromBase64url(vectors.locationKey.publicKey),
    signature: fromBase64url(vectors.locationKey.signature),
  };
  return { alice, bob, alicePublic, bobPublic, keyPair, header, payload, certificate };
}

afterEach(() => vi.restoreAllMocks());

describe('HPKE (docs/CRYPTOGRAPHY.md, "Primitives")', () => {
  it('is the pinned library, at the versions that were read', () => {
    // Upgrading means reading the diff and changing these numbers with the document.
    const require = createRequire(import.meta.url);
    const core = dirname(dirname(realpathSync(require.resolve('@hpke/core'))));
    const version = (directory: string) =>
      (JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { version: string })
        .version;
    expect(version(core)).toBe('1.10.1');
    expect(version(join(core, '..', 'common'))).toBe('1.13.0');
  });

  it('reproduces RFC 9180, appendix A.1.1', async () => {
    const v = vectors.hpke;
    const recipient = await x25519FromSeed(fromHex(v['skRm']!));
    expect(hex(new Uint8Array(await crypto.subtle.exportKey('raw', recipient.publicKey)))).toBe(
      v['pkRm'],
    );
    const sealed = await sealWithEphemeral(
      recipient.publicKey,
      fromHex(v['info']!),
      fromHex(v['aad']!),
      fromHex(v['pt']!),
      fromHex(v['ikmE']!),
    );
    expect(hex(sealed)).toBe(v['enc']! + v['ct']!);
    const opened = await hpkeOpen(recipient, fromHex(v['info']!), fromHex(v['aad']!), sealed);
    expect(hex(opened!)).toBe(v['pt']);
  });

  it('opens only with the same key, info and additional data', async () => {
    const recipient = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const other = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const sealed = await hpkeSeal(recipient.publicKey, text('info'), text('aad'), text('hello'));
    expect(sealed.length).toBe(5 + 48);
    expect(await hpkeOpen(recipient, text('info'), text('aad'), sealed)).toEqual(text('hello'));
    expect(await hpkeOpen(other, text('info'), text('aad'), sealed)).toBeNull();
    expect(await hpkeOpen(recipient, text('other'), text('aad'), sealed)).toBeNull();
    expect(await hpkeOpen(recipient, text('info'), text('other'), sealed)).toBeNull();
    const flipped = Uint8Array.from(sealed);
    flipped[40]! ^= 1;
    expect(await hpkeOpen(recipient, text('info'), text('aad'), flipped)).toBeNull();
    expect(await hpkeOpen(recipient, text('info'), text('aad'), sealed.subarray(0, 47))).toBeNull();
    // A fresh ephemeral key every time.
    const again = await hpkeSeal(recipient.publicKey, text('info'), text('aad'), text('hello'));
    expect(hex(again)).not.toBe(hex(sealed));
  });

  it('opens with a private key that cannot be exported, and never tries to', async () => {
    const recipient = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const sealed = await hpkeSeal(recipient.publicKey, text('i'), text('a'), text('secret'));
    const exported = vi.spyOn(crypto.subtle, 'exportKey');
    expect(await hpkeOpen(recipient, text('i'), text('a'), sealed)).toEqual(text('secret'));
    expect(exported.mock.calls.length).toBeGreaterThan(0);
    for (const [, key] of exported.mock.calls) expect(key.type).toBe('public');
  });

  it('refuses low-order keys, to encrypt to and as the encapsulated key', async () => {
    const recipient = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const sealed = await hpkeSeal(recipient.publicKey, text('i'), text('a'), text('secret'));
    for (const point of vectors.locationNegative.lowOrderKeys) {
      expect(await importEncryptionKey(fromHex(point)), point).toBeNull();
      expect(await usableEncryptionKey(fromHex(point)), point).toBe(false);
      const forged = Uint8Array.from(sealed);
      forged.set(fromHex(point), 0);
      expect(await hpkeOpen(recipient, text('i'), text('a'), forged), point).toBeNull();
    }
    expect(await usableEncryptionKey(fromBase64url(vectors.alice['encryptionKey']!))).toBe(true);
    expect(await importEncryptionKey(new Uint8Array(31))).toBeNull();
  });

  it('does not rest on the engine for the all-zero check', async () => {
    // An engine that hands out the all-zero secret instead of failing, as RFC 7748 allows.
    const recipient = (await crypto.subtle.generateKey({ name: 'X25519' }, false, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const sealed = await hpkeSeal(recipient.publicKey, text('i'), text('a'), text('secret'));
    vi.spyOn(crypto.subtle, 'deriveBits').mockResolvedValue(new ArrayBuffer(32));
    expect(await importEncryptionKey(fromBase64url(vectors.bob['encryptionKey']!))).toBeNull();
    expect(await hpkeOpen(recipient, text('i'), text('a'), sealed)).toBeNull();
    // What an attacker sends such an engine: sealed under the all-zero secret, which needs no
    // key. The library alone would open it.
    const forged = await hpkeSeal(recipient.publicKey, text('i'), text('a'), text('forged'));
    expect(await hpkeOpen(recipient, text('i'), text('a'), forged)).toBeNull();
  });
});

describe('location keys', () => {
  it('reproduce the certificate vector', async () => {
    const { bob, bobPublic, keyPair, certificate } = await fixture();
    const v = vectors.locationKey;
    expect(hex(locationKeyCertBytes(bob.identityId, certificate))).toBe(v.certificate);
    const made = await certifyLocationKey(bob, v.keyId, v.notAfter, keyPair);
    expect(base64url(made.publicKey)).toBe(v.publicKey);
    expect(base64url(made.signature)).toBe(v.signature);
    expect((await checkLocationKey(bobPublic, certificate, v.checkedAt)).ok).toBe(true);
  });

  it('are refused as the negative vectors say', async () => {
    const { bobPublic } = await fixture();
    const { keyId, checkedAt } = vectors.locationKey;
    for (const c of vectors.locationNegative.certificates) {
      const result = await checkLocationKey(
        bobPublic,
        {
          keyId,
          notAfter: c.notAfter,
          publicKey: fromBase64url(c.publicKey),
          signature: fromBase64url(c.signature),
        },
        checkedAt,
      );
      expect(result, c.description).toEqual({ ok: false, problem: c.expect });
    }
  });

  it('are accepted only within their lifetime, and only from their owner', async () => {
    const { alicePublic, bobPublic, certificate } = await fixture();
    const { notAfter } = certificate;
    expect((await checkLocationKey(bobPublic, certificate, notAfter - 1)).ok).toBe(true);
    expect(await checkLocationKey(bobPublic, certificate, notAfter)).toEqual({
      ok: false,
      problem: 'expired',
    });
    expect(
      (await checkLocationKey(bobPublic, certificate, notAfter - LOCATION_KEY_MAX_AHEAD_MS)).ok,
    ).toBe(true);
    expect(
      await checkLocationKey(bobPublic, certificate, notAfter - LOCATION_KEY_MAX_AHEAD_MS - 1),
    ).toEqual({ ok: false, problem: 'too-long' });
    // Another identity's pin, another ID with the same keys, or a changed field.
    const bad = { ok: false, problem: 'signature' };
    const at = vectors.locationKey.checkedAt;
    expect(await checkLocationKey(alicePublic, certificate, at)).toEqual(bad);
    expect(
      await checkLocationKey({ ...bobPublic, identityId: alicePublic.identityId }, certificate, at),
    ).toEqual(bad);
    expect(
      await checkLocationKey(bobPublic, { ...certificate, notAfter: notAfter - 1 }, at),
    ).toEqual(bad);
    const flipped = Uint8Array.from(certificate.publicKey);
    flipped[5]! ^= 1;
    expect(await checkLocationKey(bobPublic, { ...certificate, publicKey: flipped }, at)).toEqual(
      bad,
    );
  });

  it('are generated for 13 hours and survive storage as a JWK', async () => {
    const owner = await generateIdentity();
    const now = Date.UTC(2026, 11, 27, 10);
    const key = await generateLocationKey(owner, now);
    expect(key.certificate.notAfter).toBe(now + LOCATION_KEY_LIFETIME_MS);
    const checked = await checkLocationKey(await publicIdentity(owner), key.certificate, now);
    expect(checked.ok).toBe(true);
    // IndexedDB keeps the JWK; what comes back opens, and is not extractable in memory.
    const jwk = JSON.parse(JSON.stringify(await exportLocationKey(key.keyPair))) as JsonWebKey;
    const restored = await importLocationKey(jwk);
    expect(restored.privateKey.extractable).toBe(false);
    if (!checked.ok) return;
    const sealed = await hpkeSeal(checked.key, text('i'), text('a'), text('position'));
    expect(await hpkeOpen(restored, text('i'), text('a'), sealed)).toEqual(text('position'));
    const other = await generateLocationKey(owner, now);
    expect(other.certificate.keyId).not.toBe(key.certificate.keyId);
  });
});

describe('location envelopes', () => {
  it('reproduce the header, payload, signature and ciphertext vectors', async () => {
    const { alice, alicePublic, bobPublic, keyPair, header, payload, certificate } =
      await fixture();
    const v = vectors.location;
    const headerBytes = locationHeader(header);
    const payloadBytes = encodeLocationPayload(payload);
    expect(headerBytes.length).toBe(LOCATION_HEADER_BYTES);
    expect(payloadBytes.length).toBe(LOCATION_PAYLOAD_BYTES);
    expect(hex(headerBytes)).toBe(v.header);
    expect(hex(payloadBytes)).toBe(v.payloadBytes);
    expect(base64url(await sign(alice, concat(headerBytes, payloadBytes)))).toBe(v.signature);
    const checked = await checkLocationKey(bobPublic, certificate, vectors.locationKey.checkedAt);
    if (!checked.ok) throw new Error(checked.problem);
    const ciphertext = await sealLocationWithEphemeral(
      alice,
      header,
      payload,
      checked.key,
      fromHex(v.ephemeralSeed),
    );
    expect(base64url(ciphertext)).toBe(v.ciphertext);
    expect(ciphertext.length).toBe(LOCATION_CIPHERTEXT_BYTES);
    expect(
      await openLocation(keyPair, header, alicePublic.signingKey, fromBase64url(v.ciphertext)),
    ).toEqual({ ok: true, payload });
  });

  it('are refused as the negative vectors say', async () => {
    const { alicePublic, keyPair, header } = await fixture();
    for (const c of vectors.locationNegative.envelopes) {
      const result = await openLocation(
        keyPair,
        header,
        alicePublic.signingKey,
        fromBase64url(c.ciphertext),
      );
      expect(result, c.description).toEqual({ ok: false, failure: c.expect });
    }
  });

  it('open only with every header field as it was sealed', async () => {
    const { alice, alicePublic, bobPublic, keyPair, header, payload, certificate } =
      await fixture();
    const checked = await checkLocationKey(bobPublic, certificate, vectors.locationKey.checkedAt);
    if (!checked.ok) throw new Error(checked.problem);
    const ciphertext = await sealLocation(alice, header, payload, checked.key);
    const open = (changed: Partial<LocationHeader>, key = alicePublic.signingKey) =>
      openLocation(keyPair, { ...header, ...changed }, key, ciphertext);
    expect((await open({})).ok).toBe(true);
    const other = '00000000-0000-4000-8000-000000000009';
    const changes: Partial<LocationHeader>[] = [
      { protocolVersion: 2 },
      { senderId: other },
      { recipientId: other },
      { sessionId: other },
      { sequence: header.sequence + 1 },
      { timestamp: header.timestamp + 1 },
      { retainUntil: null },
      { retainUntil: header.retainUntil! + 1 },
      { keyId: other },
      { senderFingerprint: new Uint8Array(32) },
      { recipientFingerprint: new Uint8Array(32) },
    ];
    for (const changed of changes) {
      expect(await open(changed), JSON.stringify(changed)).toEqual({
        ok: false,
        failure: 'decrypt',
      });
    }
    // Decrypts, but the signature inside is not by the key pinned for this sender.
    expect(await open({}, bobPublic.signingKey)).toEqual({ ok: false, failure: 'signature' });
    // Another location key of the recipient.
    const wrongKey = await x25519FromSeed(fromHex(vectors.bob['encryptionSeed']!));
    expect(await openLocation(wrongKey, header, alicePublic.signingKey, ciphertext)).toEqual({
      ok: false,
      failure: 'decrypt',
    });
    expect(
      await openLocation(keyPair, header, alicePublic.signingKey, ciphertext.subarray(1)),
    ).toEqual({ ok: false, failure: 'length' });
  });

  it('keep 0 in the header for "no retention"', async () => {
    const { header } = await fixture();
    const none = locationHeader({ ...header, retainUntil: null });
    expect(hex(none.subarray(94, 102))).toBe('0000000000000000');
    expect(() => locationHeader({ ...header, retainUntil: 0 })).toThrow();
    expect(() => locationHeader({ ...header, senderFingerprint: new Uint8Array(31) })).toThrow();
  });

  it('have the same length for every position, and a fresh ephemeral key', async () => {
    const { alice, bobPublic, header, payload, certificate } = await fixture();
    const checked = await checkLocationKey(bobPublic, certificate, vectors.locationKey.checkedAt);
    if (!checked.ok) throw new Error(checked.problem);
    const far: LocationPayload = {
      ...payload,
      floorIndex: 65_535,
      xMm: -2_147_483_648,
      yMm: 2_147_483_647,
      accuracyCentimetres: 100_000,
      source: 2,
      approximate: true,
      outdated: true,
    };
    const [a, b, c] = await Promise.all([
      sealLocation(alice, header, payload, checked.key),
      sealLocation(alice, header, payload, checked.key),
      sealLocation(alice, { ...header, retainUntil: null }, far, checked.key),
    ]);
    expect([a.length, b.length, c.length]).toEqual([161, 161, 161]);
    expect(hex(a)).not.toBe(hex(b));
    expect(hex(a.subarray(0, 32))).not.toBe(hex(b.subarray(0, 32)));
  });

  it('refuse to seal a payload that disagrees with its header', async () => {
    const { alice, bobPublic, header, payload, certificate } = await fixture();
    const checked = await checkLocationKey(bobPublic, certificate, vectors.locationKey.checkedAt);
    if (!checked.ok) throw new Error(checked.problem);
    for (const wrong of [
      { timestamp: payload.timestamp + 1 },
      { sequence: payload.sequence + 1 },
      { sessionId: '00000000-0000-4000-8000-000000000009' },
    ]) {
      await expect(
        sealLocation(alice, header, { ...payload, ...wrong }, checked.key),
      ).rejects.toThrow();
    }
  });
});

describe('location payloads', () => {
  const payload: LocationPayload = {
    floorIndex: 3,
    xMm: -1_500,
    yMm: 250_000,
    accuracyCentimetres: 250,
    source: 2,
    approximate: true,
    outdated: false,
    timestamp: 1_798_459_199_000,
    sequence: 42,
    sessionId: '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d',
  };

  it('round-trip', () => {
    const bytes = encodeLocationPayload(payload);
    expect(bytes.length).toBe(49);
    expect(decodeLocationPayload(bytes)).toEqual(payload);
  });

  it('are refused when malformed', () => {
    const bytes = encodeLocationPayload(payload);
    const change = (offset: number, value: number) => {
      const copy = Uint8Array.from(bytes);
      copy[offset] = value;
      return decodeLocationPayload(copy);
    };
    expect(decodeLocationPayload(bytes.subarray(1))).toBeNull();
    expect(decodeLocationPayload(concat(bytes, new Uint8Array(1)))).toBeNull();
    expect(change(0, 2), 'version').toBeNull();
    expect(change(15, 3), 'source').toBeNull();
    expect(change(16, 0x04), 'flags').toBeNull();
    expect(change(16, 0x80), 'flags').toBeNull();
    expect(change(16, 0x00)).toMatchObject({ approximate: false, outdated: false });
    expect(change(16, 0x02)).toMatchObject({ approximate: false, outdated: true });
    expect(change(16, 0x03)).toMatchObject({ approximate: true, outdated: true });
    // Timestamps and sequence numbers beyond what a number holds exactly.
    expect(change(17, 0xff), 'timestamp').toBeNull();
    expect(change(25, 0xff), 'sequence').toBeNull();
    const accuracy = (centimetres: number) => {
      const copy = Uint8Array.from(bytes);
      new DataView(copy.buffer).setUint32(11, centimetres);
      return decodeLocationPayload(copy);
    };
    expect(accuracy(99)).toBeNull();
    expect(accuracy(100)).not.toBeNull();
    expect(accuracy(100_000)).not.toBeNull();
    expect(accuracy(100_001)).toBeNull();
  });

  it('cannot be encoded with values a recipient would refuse', () => {
    expect(() => encodeLocationPayload({ ...payload, accuracyCentimetres: 50 })).toThrow();
    expect(() => encodeLocationPayload({ ...payload, source: 3 as 2 })).toThrow();
    expect(() => encodeLocationPayload({ ...payload, floorIndex: 70_000 })).toThrow();
    expect(() => encodeLocationPayload({ ...payload, xMm: 3_000_000_000 })).toThrow();
    expect(() => encodeLocationPayload({ ...payload, xMm: 1.5 })).toThrow();
  });

  it('must lie on a floor of the venue and within its bounds', () => {
    const frame = { floors: 4, minXMm: -10_000, minYMm: 0, maxXMm: 500_000, maxYMm: 300_000 };
    expect(inVenue(payload, frame)).toBe(true);
    expect(inVenue({ ...payload, floorIndex: 4 }, frame)).toBe(false);
    expect(inVenue({ ...payload, xMm: -10_001 }, frame)).toBe(false);
    expect(inVenue({ ...payload, xMm: 500_001 }, frame)).toBe(false);
    expect(inVenue({ ...payload, yMm: -1 }, frame)).toBe(false);
    expect(inVenue({ ...payload, yMm: 300_001 }, frame)).toBe(false);
  });
});
