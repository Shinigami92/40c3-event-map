import { concat, context, i32, u16, u64, uuidBytes, uuidText } from './encoding.ts';
import { HPKE_OVERHEAD_BYTES, hpkeOpen, hpkeSeal, sealWithEphemeral } from './hpke.ts';
import { sign, verify, type IdentityKeys } from './identity.ts';

/*
 * The location envelope (docs/CRYPTOGRAPHY.md, "Location envelope"): a fixed-length payload
 * and the sender's signature over header and payload, sealed with HPKE to one recipient's
 * location key, with the header as additional data. The signature travels only inside the
 * ciphertext.
 */

export const LOCATION_CONTEXT = 'event-map/location/v1';
export const LOCATION_PROTOCOL_VERSION = 1;
export const LOCATION_PAYLOAD_BYTES = 49;
export const LOCATION_HEADER_BYTES = 182;
const SIGNATURE_BYTES = 64;
/** `payload || signature`. */
export const LOCATION_PLAINTEXT_BYTES = LOCATION_PAYLOAD_BYTES + SIGNATURE_BYTES;
/** `enc || sealed plaintext`: the same for every envelope. */
export const LOCATION_CIPHERTEXT_BYTES = LOCATION_PLAINTEXT_BYTES + HPKE_OVERHEAD_BYTES;

const PAYLOAD_VERSION = 1;
const FLAG_APPROXIMATE = 0x01;
const FLAG_OUTDATED = 0x02;
const KNOWN_FLAGS = FLAG_APPROXIMATE | FLAG_OUTDATED;
/** `accuracyCentimetres` a recipient accepts: 1 m to 1 km. */
export const MIN_ACCURACY_CM = 100;
export const MAX_ACCURACY_CM = 100_000;

/** 0 manual, 1 steps, 2 real. */
export type LocationSource = 0 | 1 | 2;

export interface LocationPayload {
  /** The level's place in the venue model's list of levels. */
  floorIndex: number;
  /** Venue coordinates in millimetres. */
  xMm: number;
  yMm: number;
  accuracyCentimetres: number;
  source: LocationSource;
  /** Reduced to a room, area or grid cell on the sender's device. */
  approximate: boolean;
  /**
   * The sender's device considers the position possibly outdated: set by hand or counted
   * from a fix that is old. The timestamp cannot say so, because it is the time of sending.
   */
  outdated: boolean;
  timestamp: number;
  sequence: number;
  sessionId: string;
}

/**
 * `version (1) || floorIndex (2) || x (4) || y (4) || accuracyCentimetres (4) || source (1)
 *  || flags (1) || timestamp (8) || sequence (8) || sessionId (16)`
 */
export function encodeLocationPayload(payload: LocationPayload): Uint8Array {
  if (payload.source !== 0 && payload.source !== 1 && payload.source !== 2) {
    throw new RangeError('source');
  }
  if (
    !Number.isInteger(payload.accuracyCentimetres) ||
    payload.accuracyCentimetres < MIN_ACCURACY_CM ||
    payload.accuracyCentimetres > MAX_ACCURACY_CM
  ) {
    throw new RangeError('accuracyCentimetres');
  }
  const accuracy = new Uint8Array(4);
  new DataView(accuracy.buffer).setUint32(0, payload.accuracyCentimetres);
  return concat(
    new Uint8Array([PAYLOAD_VERSION]),
    u16(payload.floorIndex),
    i32(payload.xMm),
    i32(payload.yMm),
    accuracy,
    new Uint8Array([
      payload.source,
      (payload.approximate ? FLAG_APPROXIMATE : 0) | (payload.outdated ? FLAG_OUTDATED : 0),
    ]),
    u64(payload.timestamp),
    u64(payload.sequence),
    uuidBytes(payload.sessionId),
  );
}

/**
 * The payload, or null unless it has exactly the payload length, version 1, a known source,
 * known flags and an accuracy between 1 m and 1 km. Whether the floor and the coordinates
 * exist in the venue is checked with `inVenue`.
 */
export function decodeLocationPayload(bytes: Uint8Array): LocationPayload | null {
  if (bytes.length !== LOCATION_PAYLOAD_BYTES || bytes[0] !== PAYLOAD_VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const accuracyCentimetres = view.getUint32(11);
  const source = bytes[15]!;
  const flags = bytes[16]!;
  const timestamp = view.getBigUint64(17);
  const sequence = view.getBigUint64(25);
  if (
    accuracyCentimetres < MIN_ACCURACY_CM ||
    accuracyCentimetres > MAX_ACCURACY_CM ||
    (source !== 0 && source !== 1 && source !== 2) ||
    (flags & ~KNOWN_FLAGS) !== 0 ||
    timestamp > BigInt(Number.MAX_SAFE_INTEGER) ||
    sequence > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  return {
    floorIndex: view.getUint16(1),
    xMm: view.getInt32(3),
    yMm: view.getInt32(7),
    accuracyCentimetres,
    source,
    approximate: (flags & FLAG_APPROXIMATE) !== 0,
    outdated: (flags & FLAG_OUTDATED) !== 0,
    timestamp: Number(timestamp),
    sequence: Number(sequence),
    sessionId: uuidText(bytes.subarray(33, 49)),
  };
}

/** The part of the venue a received position must lie in. */
export interface VenueFrame {
  /** How many levels the venue model has. */
  floors: number;
  /** The venue's bounds in millimetres, margin included. */
  minXMm: number;
  minYMm: number;
  maxXMm: number;
  maxYMm: number;
}

/** Whether the floor exists and the coordinates are within the venue's bounds. */
export function inVenue(payload: LocationPayload, frame: VenueFrame): boolean {
  return (
    payload.floorIndex < frame.floors &&
    payload.xMm >= frame.minXMm &&
    payload.xMm <= frame.maxXMm &&
    payload.yMm >= frame.minYMm &&
    payload.yMm <= frame.maxYMm
  );
}

/** The fields of an envelope that travel in the clear, and the two pinned fingerprints. */
export interface LocationHeader {
  protocolVersion: number;
  senderId: string;
  recipientId: string;
  sessionId: string;
  sequence: number;
  timestamp: number;
  /** End of the sender's last-known retention, or null when it is off. */
  retainUntil: number | null;
  /** The recipient's location key. */
  keyId: string;
  senderFingerprint: Uint8Array;
  recipientFingerprint: Uint8Array;
}

/**
 * `"event-map/location/v1" 0x00 || protocolVersion (8) || senderId (16) || recipientId (16)
 *  || sessionId (16) || sequence (8) || timestamp (8) || retainUntil (8, 0 = none)
 *  || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)`
 */
export function locationHeader(header: LocationHeader): Uint8Array {
  if (header.senderFingerprint.length !== 32 || header.recipientFingerprint.length !== 32) {
    throw new Error('fingerprints are 32 bytes');
  }
  // 0 stands for "none", so it cannot also be a time.
  if (header.retainUntil !== null && header.retainUntil <= 0) throw new RangeError('retainUntil');
  return concat(
    context(LOCATION_CONTEXT),
    u64(header.protocolVersion),
    uuidBytes(header.senderId),
    uuidBytes(header.recipientId),
    uuidBytes(header.sessionId),
    u64(header.sequence),
    u64(header.timestamp),
    u64(header.retainUntil ?? 0),
    uuidBytes(header.keyId),
    header.senderFingerprint,
    header.recipientFingerprint,
  );
}

const info = () => new TextEncoder().encode(LOCATION_CONTEXT);

/** The plaintext of an envelope: `payload || Ed25519-Sign(sender, header || payload)`. */
async function signedPayload(
  sender: IdentityKeys,
  header: Uint8Array,
  payload: LocationPayload,
  expected: LocationHeader,
): Promise<Uint8Array> {
  if (
    payload.timestamp !== expected.timestamp ||
    payload.sequence !== expected.sequence ||
    payload.sessionId !== expected.sessionId
  ) {
    throw new Error('payload and header disagree');
  }
  const bytes = encodeLocationPayload(payload);
  return concat(bytes, await sign(sender, concat(header, bytes)));
}

/**
 * The `ciphertext` of an envelope: signs `header || payload` and seals payload and signature
 * to the recipient's location key (from `checkLocationKey`), with the header as additional
 * data. 161 bytes.
 */
export async function sealLocation(
  sender: IdentityKeys,
  header: LocationHeader,
  payload: LocationPayload,
  recipientKey: CryptoKey,
): Promise<Uint8Array> {
  const aad = locationHeader(header);
  return hpkeSeal(recipientKey, info(), aad, await signedPayload(sender, aad, payload, header));
}

/** `sealLocation` with a chosen ephemeral key, for test vectors only. */
export async function sealLocationWithEphemeral(
  sender: IdentityKeys,
  header: LocationHeader,
  payload: LocationPayload,
  recipientKey: CryptoKey,
  ephemeralSeed: Uint8Array,
): Promise<Uint8Array> {
  const aad = locationHeader(header);
  const plaintext = await signedPayload(sender, aad, payload, header);
  return sealWithEphemeral(recipientKey, info(), aad, plaintext, ephemeralSeed);
}

export type OpenFailure =
  /** Not the length of an envelope. */
  | 'length'
  /** Does not decrypt with this key and header. */
  | 'decrypt'
  /** The signature inside is not the pinned sender's over this header and payload. */
  | 'signature'
  /** The payload is malformed, or disagrees with the header. */
  | 'payload';

/**
 * Steps 4 to 6 of the recipient's checks: decrypts with the header as additional data,
 * verifies the signature inside with the **pinned** signing key, and checks that the payload
 * is well-formed and agrees with the header. The caller has checked the header's fields and
 * the replay rule before, and records the envelope only after this succeeded.
 */
export async function openLocation(
  recipientKey: CryptoKeyPair,
  header: LocationHeader,
  senderSigningKey: Uint8Array,
  ciphertext: Uint8Array,
): Promise<{ ok: true; payload: LocationPayload } | { ok: false; failure: OpenFailure }> {
  if (ciphertext.length !== LOCATION_CIPHERTEXT_BYTES) return { ok: false, failure: 'length' };
  const aad = locationHeader(header);
  const plaintext = await hpkeOpen(recipientKey, info(), aad, ciphertext);
  if (!plaintext) return { ok: false, failure: 'decrypt' };
  // 113 bytes: the length of the ciphertext was checked, and sealing adds a fixed number.
  const bytes = plaintext.subarray(0, LOCATION_PAYLOAD_BYTES);
  const signature = plaintext.subarray(LOCATION_PAYLOAD_BYTES);
  if (!(await verify(senderSigningKey, concat(aad, bytes), signature))) {
    return { ok: false, failure: 'signature' };
  }
  const payload = decodeLocationPayload(bytes);
  if (
    !payload ||
    payload.timestamp !== header.timestamp ||
    payload.sequence !== header.sequence ||
    payload.sessionId !== header.sessionId
  ) {
    return { ok: false, failure: 'payload' };
  }
  return { ok: true, payload };
}
