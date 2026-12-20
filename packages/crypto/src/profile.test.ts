import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PROFILE_CIPHERTEXT_BYTES,
  PROFILE_HEADER_BYTES,
  PROFILE_PAYLOAD_BYTES,
  base64url,
  checkLocationKey,
  concat,
  decodeProfile,
  encodeProfile,
  fingerprint,
  fromBase64url,
  nameSkeleton,
  openProfile,
  profileHeader,
  publicIdentity,
  sealProfile,
  sign,
  validDisplayName,
  type Profile,
  type ProfileFailure,
  type ProfileHeader,
} from './index.ts';
import { identityFromSeeds, sealProfileWithEphemeral, x25519FromSeed } from './test-keys.ts';

/*
 * Profiles (docs/CRYPTOGRAPHY.md, "Profile") against the shared test vectors.
 */

const vectors = JSON.parse(
  readFileSync(new URL('../test-vectors/v1.json', import.meta.url), 'utf8'),
) as {
  alice: Record<string, string>;
  bob: Record<string, string>;
  locationKey: {
    keyId: string;
    seed: string;
    publicKey: string;
    notAfter: number;
    checkedAt: number;
    signature: string;
  };
  profile: Omit<ProfileHeader, 'senderFingerprint' | 'recipientFingerprint'> & {
    profile: Profile;
    header: string;
    payloadBytes: string;
    signature: string;
    ephemeralSeed: string;
    ciphertext: string;
  };
  profileNegative: {
    payloads: { description: string; payload: string }[];
    profiles: { description: string; expect: ProfileFailure; ciphertext: string }[];
  };
};

const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const load = (v: Record<string, string>) =>
  identityFromSeeds(v['identityId']!, fromHex(v['signingSeed']!), fromHex(v['encryptionSeed']!));
/** Characters by number, so that no invisible one stands in this file. */
const cp = (...points: number[]) => String.fromCodePoint(...points);

/** Alice, Bob, Bob's location key and the header of the `profile` vector. */
async function fixture() {
  const [alice, bob] = await Promise.all([load(vectors.alice), load(vectors.bob)]);
  const [alicePublic, bobPublic] = await Promise.all([publicIdentity(alice), publicIdentity(bob)]);
  const keyPair = await x25519FromSeed(fromHex(vectors.locationKey.seed));
  const v = vectors.profile;
  const header: ProfileHeader = {
    senderId: v.senderId,
    recipientId: v.recipientId,
    profileVersion: v.profileVersion,
    keyId: v.keyId,
    senderFingerprint: await fingerprint(alicePublic),
    recipientFingerprint: await fingerprint(bobPublic),
  };
  const checked = await checkLocationKey(
    bobPublic,
    {
      keyId: vectors.locationKey.keyId,
      notAfter: vectors.locationKey.notAfter,
      publicKey: fromBase64url(vectors.locationKey.publicKey),
      signature: fromBase64url(vectors.locationKey.signature),
    },
    vectors.locationKey.checkedAt,
  );
  if (!checked.ok) throw new Error('the location key vector does not check');
  return { alice, bob, alicePublic, bobPublic, keyPair, header, key: checked.key };
}

describe('profiles', () => {
  it('reproduce the header, payload, signature and ciphertext vectors', async () => {
    const { alice, alicePublic, keyPair, header, key } = await fixture();
    const v = vectors.profile;
    const headerBytes = profileHeader(header);
    const payload = encodeProfile(v.profile);
    expect(headerBytes).toHaveLength(PROFILE_HEADER_BYTES);
    expect(hex(headerBytes)).toBe(v.header);
    expect(payload).toHaveLength(PROFILE_PAYLOAD_BYTES);
    expect(hex(payload)).toBe(v.payloadBytes);
    expect(base64url(await sign(alice, concat(headerBytes, payload)))).toBe(v.signature);
    const ciphertext = await sealProfileWithEphemeral(
      alice,
      header,
      v.profile,
      key,
      fromHex(v.ephemeralSeed),
    );
    expect(base64url(ciphertext)).toBe(v.ciphertext);
    expect(
      await openProfile(keyPair, header, alicePublic.signingKey, fromBase64url(v.ciphertext)),
    ).toEqual({ ok: true, profile: v.profile });
  });

  it('are refused as the negative vectors say', async () => {
    const { alicePublic, keyPair, header } = await fixture();
    expect(vectors.profileNegative.payloads.length).toBeGreaterThan(8);
    for (const k of vectors.profileNegative.payloads) {
      expect(decodeProfile(fromHex(k.payload)), k.description).toBeNull();
    }
    expect(vectors.profileNegative.profiles.map((k) => k.expect).sort()).toEqual([
      'content',
      'decrypt',
      'decrypt',
      'length',
      'signature',
      'signature',
    ]);
    for (const k of vectors.profileNegative.profiles) {
      const opened = await openProfile(
        keyPair,
        header,
        alicePublic.signingKey,
        fromBase64url(k.ciphertext),
      );
      expect(opened, k.description).toEqual({ ok: false, failure: k.expect });
    }
  });

  it('open only with every header field as it was sealed', async () => {
    const { alice, alicePublic, bobPublic, keyPair, header, key } = await fixture();
    const profile: Profile = { name: 'Ada', avatar: 1 };
    const ciphertext = await sealProfile(alice, header, profile, key);
    const open = (h: ProfileHeader, signer = alicePublic.signingKey) =>
      openProfile(keyPair, h, signer, ciphertext);
    expect(await open(header)).toEqual({ ok: true, profile });
    const other = '00000000-0000-4000-8000-0000000000aa';
    const changed: Partial<ProfileHeader>[] = [
      { senderId: other },
      { recipientId: other },
      { profileVersion: header.profileVersion + 1 },
      { profileVersion: header.profileVersion - 1 },
      { keyId: other },
      { senderFingerprint: new Uint8Array(32).fill(1) },
      { recipientFingerprint: new Uint8Array(32).fill(1) },
    ];
    for (const change of changed) {
      expect(await open({ ...header, ...change }), Object.keys(change)[0]).toEqual({
        ok: false,
        failure: 'decrypt',
      });
    }
    // The right header, but another friend's signing key pinned for the sender.
    expect(await open(header, bobPublic.signingKey)).toEqual({ ok: false, failure: 'signature' });
    // Another location key.
    const otherKey = await x25519FromSeed(new Uint8Array(32).fill(9));
    expect(await openProfile(otherKey, header, alicePublic.signingKey, ciphertext)).toEqual({
      ok: false,
      failure: 'decrypt',
    });
  });

  it('have the same length with no name, a short one and the longest', async () => {
    const { alice, header, key } = await fixture();
    const names = ['', 'A', cp(0x1f680).repeat(40)];
    const sealed = await Promise.all(
      names.map((name) => sealProfile(alice, header, { name, avatar: 0 }, key)),
    );
    expect(sealed.map((c) => c.length)).toEqual(names.map(() => PROFILE_CIPHERTEXT_BYTES));
    expect(PROFILE_CIPHERTEXT_BYTES).toBe(276);
    // A fresh ephemeral key each time: the same profile never gives the same bytes.
    const again = await sealProfile(alice, header, { name: '', avatar: 0 }, key);
    expect(base64url(again)).not.toBe(base64url(sealed[0]!));
  });
});

describe('profile payloads', () => {
  it('round-trip, with a name of every length and none', () => {
    const profiles: Profile[] = [
      { name: '', avatar: 0 },
      { name: 'Ada', avatar: 16 },
      { name: 'Zo' + cp(0xeb) + ' ' + cp(0x1f680), avatar: 5 },
      { name: cp(0x1f680).repeat(40), avatar: 1 },
    ];
    for (const profile of profiles) {
      expect(decodeProfile(encodeProfile(profile)), profile.name).toEqual(profile);
    }
  });

  it('turn an avatar that is not known into none', () => {
    const bytes = encodeProfile({ name: 'Ada', avatar: 17 });
    expect(decodeProfile(bytes)).toEqual({ name: 'Ada', avatar: 0 });
    expect(decodeProfile(encodeProfile({ name: 'Ada', avatar: 0xffff }))?.avatar).toBe(0);
  });

  it('are refused at any other length', () => {
    const bytes = encodeProfile({ name: 'Ada', avatar: 0 });
    expect(decodeProfile(bytes.subarray(1))).toBeNull();
    expect(decodeProfile(concat(bytes, new Uint8Array(1)))).toBeNull();
  });

  it('cannot be encoded with a name a recipient would refuse', () => {
    for (const name of ['Ada ', ' Ada', 'a'.repeat(41), 'Ada' + cp(0x202e), 'e' + cp(0x301)]) {
      expect(() => encodeProfile({ name, avatar: 0 }), JSON.stringify(name)).toThrow(RangeError);
    }
    expect(() => encodeProfile({ name: 'Ada', avatar: -1 })).toThrow(RangeError);
    expect(() => encodeProfile({ name: 'Ada', avatar: 0x10000 })).toThrow(RangeError);
    expect(() => encodeProfile({ name: 'Ada', avatar: 1.5 })).toThrow(RangeError);
  });
});

describe('display names', () => {
  it('are at most 40 characters, counted as code points', () => {
    expect(validDisplayName('a'.repeat(40))).toBe(true);
    expect(validDisplayName('a'.repeat(41))).toBe(false);
    // 40 characters of two UTF-16 units each.
    expect(validDisplayName(cp(0x1f680).repeat(40))).toBe(true);
    expect(validDisplayName(cp(0x1f680).repeat(41))).toBe(false);
  });

  it('carry nothing that steers the text or hides', () => {
    const refused = [
      // Bidirectional controls, one of each group.
      0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068,
      0x2069,
      // Control characters, and line and paragraph separators.
      0x00, 0x09, 0x0a, 0x0d, 0x1b, 0x7f, 0x85, 0x9f, 0x2028, 0x2029,
    ];
    for (const point of refused) {
      expect(validDisplayName('Ada' + cp(point) + 'B'), point.toString(16)).toBe(false);
    }
    // Their neighbours pass.
    for (const point of [0x200d, 0x2065, 0x206a, 0x2027, 0x202f]) {
      expect(validDisplayName('Ada' + cp(point) + 'B'), point.toString(16)).toBe(true);
    }
    // Half of a surrogate pair.
    expect(validDisplayName('Ada' + String.fromCharCode(0xd83d))).toBe(false);
  });

  it('are in NFC, without a space at either end, and show something', () => {
    expect(validDisplayName('Ren' + cp(0xe9))).toBe(true);
    expect(validDisplayName('Rene' + cp(0x301))).toBe(false);
    expect(validDisplayName(' Ada')).toBe(false);
    expect(validDisplayName('Ada ')).toBe(false);
    expect(validDisplayName('Ada Lovelace')).toBe(true);
    // Zero-width space, word joiner, a variation selector, a combining mark on its own.
    for (const invisible of [cp(0x200b), cp(0x2060) + cp(0x200b), cp(0xfe0f), cp(0x301)]) {
      expect(validDisplayName(invisible)).toBe(false);
    }
    // Letters and symbols that are blank by design (review of 2026-12-20, C11): Hangul
    // fillers and the blank Braille pattern. With something to see next to them, they pass.
    for (const point of [0x115f, 0x1160, 0x3164, 0xffa0, 0x2800]) {
      expect(validDisplayName(cp(point, point)), point.toString(16)).toBe(false);
      expect(validDisplayName('Ada' + cp(point) + 'B'), point.toString(16)).toBe(true);
    }
    // Hangul syllables and a Braille letter show.
    expect(validDisplayName(cp(0xd55c, 0xae00))).toBe(true);
    expect(validDisplayName(cp(0x2801))).toBe(true);
    // No name at all is a choice, not a mistake.
    expect(validDisplayName('')).toBe(true);
  });

  it('compare as look-alikes after NFKC, lower case and dropping what does not show', () => {
    const same = [
      'Ada',
      'ADA',
      'a d a',
      'A' + cp(0x200b) + 'da',
      // Fullwidth letters.
      cp(0xff21, 0xff44, 0xff41),
      'Ada' + cp(0xfe0f),
      'Ada' + cp(0x3164),
      cp(0x2800) + 'Ada',
    ];
    for (const name of same) expect(nameSkeleton(name), name).toBe('ada');
    // A Cyrillic letter that looks the same is another letter: this check does not catch it.
    expect(nameSkeleton(cp(0x410) + 'da')).not.toBe('ada');
    expect(nameSkeleton('Adam')).not.toBe('ada');
    // A compatibility character that stands for capitals: the telephone sign is "TEL".
    expect(nameSkeleton(cp(0x2121))).toBe('tel');
  });
});
