import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base64url, fromBase64url, sha256 } from './encoding.ts';
import { SAFETY_CODE_PREFIX, checkSafetyCode, safetyCode } from './safety-code.ts';

const vectors = JSON.parse(
  readFileSync(new URL('../test-vectors/v1.json', import.meta.url), 'utf8'),
) as {
  alice: { fingerprint: string };
  bob: { fingerprint: string };
  safetyCode: { hashed: string; aliceShowsBob: string; bobShowsAlice: string };
};
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
const alice = fromHex(vectors.alice.fingerprint);
const bob = fromHex(vectors.bob.fingerprint);
const carol = new Uint8Array(32).fill(7);
const fake = new Uint8Array(32).fill(9);

describe('safety code', () => {
  it('matches the test vectors', async () => {
    expect(await safetyCode(alice, bob)).toBe(vectors.safetyCode.aliceShowsBob);
    expect(await safetyCode(bob, alice)).toBe(vectors.safetyCode.bobShowsAlice);
    expect(await checkSafetyCode(vectors.safetyCode.aliceShowsBob, bob, alice)).toBe('match');
    expect(await checkSafetyCode(vectors.safetyCode.bobShowsAlice, alice, bob)).toBe('match');
  });

  it('is the hash of the context and both fingerprints, the shower’s first', async () => {
    const hashed = fromHex(vectors.safetyCode.hashed);
    expect(new TextDecoder().decode(hashed.subarray(0, 25))).toBe('event-map/safety-code/v1\0');
    expect(hashed.subarray(25, 57)).toEqual(alice);
    expect(hashed.subarray(57)).toEqual(bob);
    expect(vectors.safetyCode.aliceShowsBob).toBe(
      SAFETY_CODE_PREFIX + base64url(await sha256(hashed)),
    );
  });

  it('differs on the two devices, and a device knows its own', async () => {
    expect(await safetyCode(alice, bob)).not.toBe(await safetyCode(bob, alice));
    expect(await checkSafetyCode(await safetyCode(bob, alice), bob, alice)).toBe('own');
  });

  it('does not match when the friend’s device is another identity than the pinned one', async () => {
    // Bob pinned a fake Alice: the real Alice's code is not from that identity.
    expect(await checkSafetyCode(await safetyCode(alice, bob), bob, fake)).toBe('mismatch');
    // Carol's code for Bob, scanned in Alice's entry.
    expect(await checkSafetyCode(await safetyCode(carol, bob), bob, alice)).toBe('mismatch');
  });

  it('does not match when the friend’s device has other keys for this device', async () => {
    // Alice pinned a fake Bob.
    expect(await checkSafetyCode(await safetyCode(alice, fake), bob, alice)).toBe('mismatch');
    // Alice shows the code she has for Carol.
    expect(await checkSafetyCode(await safetyCode(alice, carol), bob, alice)).toBe('mismatch');
  });

  it('compares every byte', async () => {
    const code = fromBase64url((await safetyCode(alice, bob)).slice(SAFETY_CODE_PREFIX.length));
    expect(code).toHaveLength(32);
    for (let at = 0; at < code.length; at++) {
      const changed = code.slice();
      changed[at]! ^= 1;
      const text = SAFETY_CODE_PREFIX + base64url(changed);
      expect(await checkSafetyCode(text, bob, alice), `byte ${at}`).toBe('mismatch');
    }
  });

  it('refuses what is not a safety code', async () => {
    const good = await safetyCode(alice, bob);
    const encoded = good.slice(SAFETY_CODE_PREFIX.length);
    expect(await checkSafetyCode(good, bob, alice)).toBe('match');
    for (const text of [
      '',
      encoded,
      `https://map.example.org/#${good}`,
      ` ${good}`,
      `${good} `,
      good.slice(0, -1),
      `${good}A`,
      good.replace('event-map-safety-v1:', 'event-map-safety-v2:'),
      `${SAFETY_CODE_PREFIX}${'*'.repeat(43)}`,
      `${SAFETY_CODE_PREFIX}${base64url(new Uint8Array(31))}`,
      `${SAFETY_CODE_PREFIX}${base64url(new Uint8Array(33))}`,
    ]) {
      expect(await checkSafetyCode(text, bob, alice), text).toBe('invalid');
    }
  });

  it('accepts one spelling of a code only', async () => {
    const good = await safetyCode(alice, bob);
    // The last character carries four bits of the last byte; its other two bits are zero.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(good.at(-1)!);
    expect(last % 4).toBe(0);
    const other = good.slice(0, -1) + alphabet[last + 1];
    expect(fromBase64url(other.slice(SAFETY_CODE_PREFIX.length))).toEqual(
      fromBase64url(good.slice(SAFETY_CODE_PREFIX.length)),
    );
    expect(await checkSafetyCode(other, bob, alice)).toBe('invalid');
  });

  it('takes fingerprints of 32 bytes only', async () => {
    await expect(async () => safetyCode(alice.subarray(0, 31), bob)).rejects.toThrow(RangeError);
    await expect(async () => safetyCode(alice, new Uint8Array(33))).rejects.toThrow(RangeError);
    await expect(async () =>
      checkSafetyCode(await safetyCode(alice, bob), bob, alice.subarray(0, 31)),
    ).rejects.toThrow(RangeError);
  });
});
