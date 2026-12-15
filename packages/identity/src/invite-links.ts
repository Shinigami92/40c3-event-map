import { base64url, fromBase64url } from '@event-map/crypto';

/*
 * What QR codes and links carry (docs/CRYPTOGRAPHY.md, "Friend connections"). Everything is
 * in the URL fragment, which browsers never send to a server:
 *
 *   invitation  #i=<token>.<commitment>[.<code>]   (the code only in shared links)
 *   response    #r=<invitationId>.<commitment>
 *
 * The commitment binds the sender's identity bundle to this one invitation
 * (`invitationCommitment`, `responseCommitment` in @event-map/crypto).
 */

export type ScannedLink =
  | { kind: 'invite'; token: string; commitment: Uint8Array; code: string | null }
  | { kind: 'response'; invitationId: string; commitment: Uint8Array };

/** Crockford's base32: no I, L, O or U. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Accepts what people type: lower case, spaces, dashes, and O/I/L for 0/1. */
export function normalizeCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
}

export function isValidCode(code: string): boolean {
  return code.length === 8 && [...code].every((c) => CODE_ALPHABET.includes(c));
}

/** `ABCD-EFGH`, easier to read out. */
export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

function bytes(text: string, length: number): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const decoded = fromBase64url(text);
    return decoded.length === length ? decoded : null;
  } catch {
    return null;
  }
}

export function invitationLink(
  origin: string,
  token: string,
  commitment: Uint8Array,
  code?: string,
): string {
  const parts = [token, base64url(commitment), ...(code ? [code] : [])];
  return `${origin}/#i=${parts.join('.')}`;
}

export function responseLink(origin: string, invitationId: string, commitment: Uint8Array) {
  return `${origin}/#r=${invitationId}.${base64url(commitment)}`;
}

/**
 * Reads a scanned QR code or an opened link. Only the fragment counts: the origin of a
 * scanned code is ignored, the token always goes to this app's own server.
 */
export function parseLink(text: string): ScannedLink | null {
  const hash = text.trim().split('#')[1];
  if (!hash) return null;
  const [key, value] = [hash.slice(0, 2), hash.slice(2)];
  const parts = value.split('.');
  if (key === 'i=' && (parts.length === 2 || parts.length === 3)) {
    const [token, value, code] = parts as [string, string, string | undefined];
    const commitment = bytes(value, 32);
    if (!bytes(token, 32) || !commitment) return null;
    if (code !== undefined && !isValidCode(code)) return null;
    return { kind: 'invite', token, commitment, code: code ?? null };
  }
  if (key === 'r=' && parts.length === 2) {
    const [invitationId, value] = parts as [string, string];
    const commitment = bytes(value, 32);
    if (!UUID.test(invitationId) || !commitment) return null;
    return { kind: 'response', invitationId, commitment };
  }
  return null;
}
