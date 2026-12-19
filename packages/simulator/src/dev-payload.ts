import type { Point2D } from '@event-map/venue-model';

/*
 * NOT ENCRYPTED. Development only.
 *
 * Simulated attendees put their position into the envelope's `ciphertext` field as plain
 * base64url JSON, so that the simulator can exercise the real server path (SPEC.md §8.3)
 * at any speed and with hundreds of attendees, without keys for each. The app's own feed
 * encrypts end to end (docs/CRYPTOGRAPHY.md) and never reads this format.
 *
 * This file is part of the simulator, which production builds do not contain, and it is
 * only ever used with synthetic identities and synthetic positions against a local
 * `dev-auth` server. Real positions must never be encoded this way, and the end-to-end
 * receive path must never fall back to `decodeDevPayload` when decryption fails.
 * `scripts/check-release.ts` fails a build that contains `FORMAT`, and servers without
 * `dev-auth` refuse these payloads.
 */

const FORMAT = 'dev-unencrypted-v1';

export interface DevPayload {
  levelId: string;
  point: Point2D;
  accuracyMeters: number;
}

function toBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function encodeDevPayload(payload: DevPayload): string {
  const json = JSON.stringify({ format: FORMAT, ...payload });
  return toBase64url(new TextEncoder().encode(json));
}

/** Returns null for anything that is not a development payload. */
export function decodeDevPayload(ciphertext: string): DevPayload | null {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(fromBase64url(ciphertext)));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { format, levelId, point, accuracyMeters } = value as Record<string, unknown>;
  if (
    format !== FORMAT ||
    typeof levelId !== 'string' ||
    !Array.isArray(point) ||
    point.length !== 2 ||
    !point.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    typeof accuracyMeters !== 'number' ||
    !(accuracyMeters >= 0)
  ) {
    return null;
  }
  return { levelId, point: [point[0] as number, point[1] as number], accuracyMeters };
}
