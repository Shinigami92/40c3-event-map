import type { EncryptedLocationEnvelope } from './generated/EncryptedLocationEnvelope.ts';
import type { EncryptedProfile } from './generated/EncryptedProfile.ts';
import type { LocationKeyCertificate } from './generated/LocationKeyCertificate.ts';
import type { RejectCode } from './generated/RejectCode.ts';
import type { RevocationNotice } from './generated/RevocationNotice.ts';
import type { ServerMessage } from './generated/ServerMessage.ts';

export const PROTOCOL_VERSION = 1;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** Every reject code; `satisfies` makes the compiler flag codes added on the server. */
const REJECT_CODES = {
  invalidMessage: true,
  unsupportedVersion: true,
  rateLimited: true,
  tooManyEnvelopes: true,
  tooLarge: true,
  wrongSender: true,
  stale: true,
  outOfOrder: true,
  invalidRetention: true,
  notSharing: true,
} as const satisfies Record<RejectCode, true>;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isUint = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isBase64url = (value: unknown): value is string =>
  typeof value === 'string' && BASE64URL.test(value);

/** Accepts exactly these keys, so unexpected data never slips through. */
function hasKeys(value: Json, keys: readonly string[]): boolean {
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => key in value);
}

function parseEnvelope(value: unknown): EncryptedLocationEnvelope | null {
  if (
    !isObject(value) ||
    !hasKeys(value, [
      'protocolVersion',
      'senderId',
      'recipientId',
      'sessionId',
      'sequence',
      'timestamp',
      'retainUntil',
      'keyId',
      'ciphertext',
    ])
  ) {
    return null;
  }
  const { protocolVersion, senderId, recipientId, sessionId, sequence, timestamp, retainUntil } =
    value;
  const { keyId, ciphertext } = value;
  if (
    !isUint(protocolVersion) ||
    !isUuid(senderId) ||
    !isUuid(recipientId) ||
    !isUuid(sessionId) ||
    !isUint(sequence) ||
    !isUint(timestamp) ||
    !(retainUntil === null || isUint(retainUntil)) ||
    !isUuid(keyId) ||
    !isBase64url(ciphertext)
  ) {
    return null;
  }
  return {
    protocolVersion,
    senderId,
    recipientId,
    sessionId,
    sequence,
    timestamp,
    retainUntil,
    keyId,
    ciphertext,
  };
}

/**
 * A location-key certificate as the server hands it out (in `GET /friends` and the
 * `locationKey` message), or null. Only the form is checked here: whether it is the
 * friend's is decided against the pinned signing key (`checkLocationKey`).
 */
export function parseLocationKeyCertificate(value: unknown): LocationKeyCertificate | null {
  if (!isObject(value) || !hasKeys(value, ['keyId', 'notAfter', 'publicKey', 'signature'])) {
    return null;
  }
  const { keyId, notAfter, publicKey, signature } = value;
  if (!isUuid(keyId) || !isUint(notAfter) || !isBase64url(publicKey) || !isBase64url(signature)) {
    return null;
  }
  return { keyId, notAfter, publicKey, signature };
}

/** A profile's ciphertext is 276 bytes (docs/CRYPTOGRAPHY.md, "Profile"), in base64url. */
export const PROFILE_CIPHERTEXT_CHARS = 368;

/**
 * A sealed profile as the server hands it out (in `GET /friends` and the `profile`
 * message), or null. Only the form is checked here: whether it is the friend's is decided
 * by opening it with the pinned signing key.
 */
export function parseEncryptedProfile(value: unknown): EncryptedProfile | null {
  if (!isObject(value) || !hasKeys(value, ['profileVersion', 'keyId', 'ciphertext'])) return null;
  const { profileVersion, keyId, ciphertext } = value;
  if (
    !isUint(profileVersion) ||
    !isUuid(keyId) ||
    !isBase64url(ciphertext) ||
    ciphertext.length !== PROFILE_CIPHERTEXT_CHARS
  ) {
    return null;
  }
  return { profileVersion, keyId, ciphertext };
}

/** A 64-byte signature in base64url. */
const SIGNATURE_CHARS = 86;

/**
 * The answer to `POST /revocations`, or null. Only the form is checked here: whether a
 * signature revokes a friend is decided against the keys pinned for that friend.
 */
export function parseRevocations(value: unknown): RevocationNotice[] | null {
  if (!isObject(value) || !hasKeys(value, ['revoked'])) return null;
  const { revoked } = value;
  if (!Array.isArray(revoked)) return null;
  const notices: RevocationNotice[] = [];
  for (const entry of revoked as unknown[]) {
    if (!isObject(entry) || !hasKeys(entry, ['identityId', 'signature'])) return null;
    const { identityId, signature } = entry;
    if (!isUuid(identityId) || !isBase64url(signature) || signature.length !== SIGNATURE_CHARS) {
      return null;
    }
    notices.push({ identityId, signature });
  }
  return notices;
}

/**
 * Parses one WebSocket text frame from the server. Returns null for anything that is not a
 * well-formed message of this protocol version; callers ignore those.
 */
export function parseServerMessage(text: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'welcome': {
      const { protocolVersion, identityId, heartbeatIntervalMs, presenceTtlMs } = value;
      if (
        !hasKeys(value, [
          'type',
          'protocolVersion',
          'identityId',
          'heartbeatIntervalMs',
          'presenceTtlMs',
        ]) ||
        protocolVersion !== PROTOCOL_VERSION ||
        !isUuid(identityId) ||
        !isUint(heartbeatIntervalMs) ||
        !isUint(presenceTtlMs)
      ) {
        return null;
      }
      return {
        type: 'welcome',
        protocolVersion,
        identityId,
        heartbeatIntervalMs,
        presenceTtlMs,
      };
    }
    case 'presence': {
      const { identityId, online } = value;
      if (
        !hasKeys(value, ['type', 'identityId', 'online']) ||
        !isUuid(identityId) ||
        typeof online !== 'boolean'
      ) {
        return null;
      }
      return { type: 'presence', identityId, online };
    }
    case 'location': {
      const envelope = parseEnvelope(value.envelope);
      const { held } = value;
      if (!hasKeys(value, ['type', 'envelope', 'held']) || !envelope || typeof held !== 'boolean') {
        return null;
      }
      return { type: 'location', envelope, held };
    }
    case 'sharingStopped': {
      const { identityId } = value;
      if (!hasKeys(value, ['type', 'identityId']) || !isUuid(identityId)) return null;
      return { type: 'sharingStopped', identityId };
    }
    case 'locationKey': {
      const { identityId } = value;
      const certificate = parseLocationKeyCertificate(value.certificate);
      if (!hasKeys(value, ['type', 'identityId', 'certificate']) || !isUuid(identityId)) {
        return null;
      }
      if (!certificate) return null;
      return { type: 'locationKey', identityId, certificate };
    }
    case 'profile': {
      const { identityId } = value;
      const profile = parseEncryptedProfile(value.profile);
      if (!hasKeys(value, ['type', 'identityId', 'profile']) || !isUuid(identityId) || !profile) {
        return null;
      }
      return { type: 'profile', identityId, profile };
    }
    case 'rejected': {
      const { code, sequence } = value;
      if (
        !hasKeys(value, ['type', 'code', 'sequence']) ||
        typeof code !== 'string' ||
        !Object.hasOwn(REJECT_CODES, code) ||
        !(sequence === null || isUint(sequence))
      ) {
        return null;
      }
      return { type: 'rejected', code: code as RejectCode, sequence };
    }
    default:
      return null;
  }
}
