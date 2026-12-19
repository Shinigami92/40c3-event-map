import { base64url, concat, context, fromBase64url, sameBytes, sha256 } from './encoding.ts';

/*
 * The safety code (docs/CRYPTOGRAPHY.md, "Link or short code"): a hash of the two
 * fingerprints, for a QR code that the friend's device scans. A scan compares all of it,
 * where people who read a safety number often compare only its start.
 *
 * It is plain text and no link, so nothing opened from a message can stand in for a scan.
 * It holds nothing secret: whoever knows both public identities can make it. What it proves
 * comes from where it was scanned, the screen of the friend's own phone. It names neither
 * identity (SPEC.md §10: no permanent identifier in a QR code).
 */

export const SAFETY_CODE_CONTEXT = 'event-map/safety-code/v1';
export const SAFETY_CODE_PREFIX = 'event-map-safety-v1:';
const FINGERPRINT_BYTES = 32;

/** `SHA-256("event-map/safety-code/v1" 0x00 || shownBy || shownFor)` */
function codeBytes(shownBy: Uint8Array, shownFor: Uint8Array): Promise<Uint8Array> {
  if (shownBy.length !== FINGERPRINT_BYTES || shownFor.length !== FINGERPRINT_BYTES) {
    throw new RangeError('a fingerprint has 32 bytes');
  }
  return sha256(concat(context(SAFETY_CODE_CONTEXT), shownBy, shownFor));
}

/**
 * What a device shows one friend: a hash of its own fingerprint, then the fingerprint it
 * pinned for that friend. The order makes the code differ on the two devices, so that a
 * device never accepts its own.
 */
export async function safetyCode(own: Uint8Array, friend: Uint8Array): Promise<string> {
  return SAFETY_CODE_PREFIX + base64url(await codeBytes(own, friend));
}

/**
 * - `match`: the friend's device is the identity pinned here, and it pinned this device's
 *   identity: both have the right keys.
 * - `own`: the code this device shows that friend.
 * - `mismatch`: a safety code, but not the one the friend's device has to show: it is from
 *   someone else or for someone else, or one of the two devices holds other keys.
 */
export type SafetyCodeCheck = 'match' | 'own' | 'mismatch' | 'invalid';

/**
 * Compares a scanned safety code with what this device holds: `own` is its fingerprint,
 * `friend` the one it pinned for the friend whose code this should be.
 */
export async function checkSafetyCode(
  text: string,
  own: Uint8Array,
  friend: Uint8Array,
): Promise<SafetyCodeCheck> {
  if (!text.startsWith(SAFETY_CODE_PREFIX)) return 'invalid';
  const encoded = text.slice(SAFETY_CODE_PREFIX.length);
  // 43 characters are the 32 bytes of the hash.
  if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) return 'invalid';
  const scanned = fromBase64url(encoded);
  // One spelling per code: the last character has bits that carry nothing.
  if (base64url(scanned) !== encoded) return 'invalid';
  if (sameBytes(scanned, await codeBytes(friend, own))) return 'match';
  return sameBytes(scanned, await codeBytes(own, friend)) ? 'own' : 'mismatch';
}
