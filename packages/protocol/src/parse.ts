import type { EncryptedLocationEnvelope } from './generated/EncryptedLocationEnvelope.ts';
import type { RejectCode } from './generated/RejectCode.ts';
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
      'ciphertext',
      'signature',
    ])
  ) {
    return null;
  }
  const { protocolVersion, senderId, recipientId, sessionId, sequence, timestamp, retainUntil } =
    value;
  const { ciphertext, signature } = value;
  if (
    !isUint(protocolVersion) ||
    !isUuid(senderId) ||
    !isUuid(recipientId) ||
    !isUuid(sessionId) ||
    !isUint(sequence) ||
    !isUint(timestamp) ||
    !(retainUntil === null || isUint(retainUntil)) ||
    !isBase64url(ciphertext) ||
    !isBase64url(signature)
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
    ciphertext,
    signature,
  };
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
      const { protocolVersion, identityId, sessionId, heartbeatIntervalMs, presenceTtlMs } = value;
      if (
        !hasKeys(value, [
          'type',
          'protocolVersion',
          'identityId',
          'sessionId',
          'heartbeatIntervalMs',
          'presenceTtlMs',
        ]) ||
        protocolVersion !== PROTOCOL_VERSION ||
        !isUuid(identityId) ||
        !isUuid(sessionId) ||
        !isUint(heartbeatIntervalMs) ||
        !isUint(presenceTtlMs)
      ) {
        return null;
      }
      return {
        type: 'welcome',
        protocolVersion,
        identityId,
        sessionId,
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
