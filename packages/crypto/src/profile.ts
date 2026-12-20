import { concat, context, u16, u64, uuidBytes } from './encoding.ts';
import { HPKE_OVERHEAD_BYTES, hpkeOpen, hpkeSeal, sealWithEphemeral } from './hpke.ts';
import { sign, verify, type IdentityKeys } from './identity.ts';

/*
 * The profile (docs/CRYPTOGRAPHY.md, "Profile"): an optional display name and avatar for
 * friends verified in person. Built like a location envelope: a fixed-length payload and
 * the sender's signature over header and payload, sealed with HPKE to one recipient's
 * location key, with the header as additional data.
 */

export const PROFILE_CONTEXT = 'event-map/profile/v1';
/** The name's place in the payload: 40 characters of 4 bytes each at most. */
export const PROFILE_NAME_BYTES = 160;
export const PROFILE_NAME_CHARACTERS = 40;
export const PROFILE_PAYLOAD_BYTES = 4 + PROFILE_NAME_BYTES;
export const PROFILE_HEADER_BYTES = 141;
const SIGNATURE_BYTES = 64;
/** `enc || sealed (profile || signature)`: the same for every profile. */
export const PROFILE_CIPHERTEXT_BYTES =
  PROFILE_PAYLOAD_BYTES + SIGNATURE_BYTES + HPKE_OVERHEAD_BYTES;
/** Avatars are numbers of preset symbols, 1 to this; 0 is none. */
export const PROFILE_AVATARS = 16;

const PAYLOAD_VERSION = 1;

export interface Profile {
  /** The display name, or the empty string for none. */
  name: string;
  /** 0 for none, or the number of a preset symbol. */
  avatar: number;
}

/**
 * Control characters, line and paragraph separators, what changes the text direction, and
 * halves of a surrogate pair on their own.
 */
const FORBIDDEN = /[\p{Cc}\p{Cs}\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
/**
 * What does not show: spaces, format characters, variation selectors, combining marks, and
 * the letters and symbols that are blank by design: the Hangul fillers (U+115F, U+1160,
 * U+3164, U+FFA0, all default ignorable) and the blank Braille pattern (U+2800), so that a
 * name of nothing but those has nothing to see (review of 2026-12-20, C11).
 */
const INVISIBLE = /[\p{Z}\p{Cf}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\uFE00-\uFE0F\u2800]/gu;

/**
 * Whether a display name may be sent and shown: at most 40 characters, in NFC, nothing that
 * steers the text, no space at either end and something to see. The empty string is "no
 * name" and valid.
 */
export function validDisplayName(name: string): boolean {
  if (name === '') return true;
  return (
    name.normalize('NFC') === name &&
    [...name].length <= PROFILE_NAME_CHARACTERS &&
    !FORBIDDEN.test(name) &&
    name.trim() === name &&
    name.replace(INVISIBLE, '') !== ''
  );
}

/**
 * What two names are compared by to warn about look-alikes: NFKC, lower case, without
 * invisible characters and spaces. Letters of another script that look the same differ.
 */
export function nameSkeleton(name: string): string {
  return name.normalize('NFKC').toLowerCase().normalize('NFKC').replace(INVISIBLE, '');
}

/** `version (1) || avatar (2) || nameLength (1) || name (160, UTF-8, zero padded)` */
export function encodeProfile(profile: Profile): Uint8Array {
  if (!validDisplayName(profile.name)) throw new RangeError('name');
  if (!Number.isInteger(profile.avatar) || profile.avatar < 0 || profile.avatar > 0xffff) {
    throw new RangeError('avatar');
  }
  const name = new TextEncoder().encode(profile.name);
  const padded = new Uint8Array(PROFILE_NAME_BYTES);
  padded.set(name);
  return concat(
    new Uint8Array([PAYLOAD_VERSION]),
    u16(profile.avatar),
    new Uint8Array([name.length]),
    padded,
  );
}

/**
 * The profile, or null unless it has exactly the payload length, version 1, zero padding and
 * a valid display name (or none). An avatar number that is not known becomes none.
 */
export function decodeProfile(bytes: Uint8Array): Profile | null {
  if (bytes.length !== PROFILE_PAYLOAD_BYTES || bytes[0] !== PAYLOAD_VERSION) return null;
  const length = bytes[3]!;
  if (length > PROFILE_NAME_BYTES) return null;
  if (bytes.subarray(4 + length).some((byte) => byte !== 0)) return null;
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(4, 4 + length),
    );
  } catch {
    return null;
  }
  if (!validDisplayName(name)) return null;
  const avatar = (bytes[1]! << 8) | bytes[2]!;
  return { name, avatar: avatar <= PROFILE_AVATARS ? avatar : 0 };
}

/** The fields of a profile that travel in the clear, and the two pinned fingerprints. */
export interface ProfileHeader {
  senderId: string;
  recipientId: string;
  /** The sender's counter of changes. */
  profileVersion: number;
  /** The recipient's location key. */
  keyId: string;
  senderFingerprint: Uint8Array;
  recipientFingerprint: Uint8Array;
}

/**
 * `"event-map/profile/v1" 0x00 || senderId (16) || recipientId (16) || profileVersion (8)
 *  || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)`
 */
export function profileHeader(header: ProfileHeader): Uint8Array {
  if (header.senderFingerprint.length !== 32 || header.recipientFingerprint.length !== 32) {
    throw new Error('fingerprints are 32 bytes');
  }
  return concat(
    context(PROFILE_CONTEXT),
    uuidBytes(header.senderId),
    uuidBytes(header.recipientId),
    u64(header.profileVersion),
    uuidBytes(header.keyId),
    header.senderFingerprint,
    header.recipientFingerprint,
  );
}

const info = () => new TextEncoder().encode(PROFILE_CONTEXT);

/** The plaintext: `profile || Ed25519-Sign(sender, profileHeader || profile)`. */
async function signedProfile(
  sender: IdentityKeys,
  header: Uint8Array,
  profile: Profile,
): Promise<Uint8Array> {
  const bytes = encodeProfile(profile);
  return concat(bytes, await sign(sender, concat(header, bytes)));
}

/**
 * The `ciphertext` of a profile: signs `profileHeader || profile` and seals profile and
 * signature to the recipient's location key (from `checkLocationKey`), with the header as
 * additional data. 276 bytes.
 */
export async function sealProfile(
  sender: IdentityKeys,
  header: ProfileHeader,
  profile: Profile,
  recipientKey: CryptoKey,
): Promise<Uint8Array> {
  const aad = profileHeader(header);
  return hpkeSeal(recipientKey, info(), aad, await signedProfile(sender, aad, profile));
}

/** `sealProfile` with a chosen ephemeral key, for test vectors only. */
export async function sealProfileWithEphemeral(
  sender: IdentityKeys,
  header: ProfileHeader,
  profile: Profile,
  recipientKey: CryptoKey,
  ephemeralSeed: Uint8Array,
): Promise<Uint8Array> {
  const aad = profileHeader(header);
  const plaintext = await signedProfile(sender, aad, profile);
  return sealWithEphemeral(recipientKey, info(), aad, plaintext, ephemeralSeed);
}

export type ProfileFailure =
  /** Not the length of a profile. */
  | 'length'
  /** Does not decrypt with this key and header. */
  | 'decrypt'
  /** The signature inside is not the pinned sender's over this header and profile. */
  | 'signature'
  /** The content is malformed, or the name is not one to show. */
  | 'content';

/**
 * Decrypts with the header as additional data, verifies the signature inside with the
 * **pinned** signing key, and validates the content. The caller has checked the header's
 * fields before (for itself, from a verified friend, newer than what it has).
 */
export async function openProfile(
  recipientKey: CryptoKeyPair,
  header: ProfileHeader,
  senderSigningKey: Uint8Array,
  ciphertext: Uint8Array,
): Promise<{ ok: true; profile: Profile } | { ok: false; failure: ProfileFailure }> {
  if (ciphertext.length !== PROFILE_CIPHERTEXT_BYTES) return { ok: false, failure: 'length' };
  const aad = profileHeader(header);
  const plaintext = await hpkeOpen(recipientKey, info(), aad, ciphertext);
  if (!plaintext) return { ok: false, failure: 'decrypt' };
  const bytes = plaintext.subarray(0, PROFILE_PAYLOAD_BYTES);
  const signature = plaintext.subarray(PROFILE_PAYLOAD_BYTES);
  if (!(await verify(senderSigningKey, concat(aad, bytes), signature))) {
    return { ok: false, failure: 'signature' };
  }
  const profile = decodeProfile(bytes);
  return profile ? { ok: true, profile } : { ok: false, failure: 'content' };
}
