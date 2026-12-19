import { base64url, concat, context, fromBase64url, uuidBytes, uuidText } from './encoding.ts';
import {
  identityBundle,
  publicIdentity,
  sign,
  verify,
  type IdentityKeys,
  type PublicIdentity,
} from './identity.ts';

/*
 * Revoking an identity (docs/CRYPTOGRAPHY.md, "Revoking an identity"). The certificate is a
 * signature by the identity over its own public bundle. The user keeps it away from the
 * device; the server and every friend can check it, and it gives away nothing but the
 * public keys.
 */

export const REVOCATION_CONTEXT = 'event-map/revoke/v1';
/** How a certificate starts when it is kept as text. */
export const REVOCATION_PREFIX = 'event-map-revoke-v1:';
/** identityId (16) || signingKey (32) || encryptionKey (32) || signature (64) */
const CERTIFICATE_BYTES = 144;
const CERTIFICATE_CHARACTERS = 192;

export interface RevocationCertificate {
  identity: PublicIdentity;
  /** Ed25519, 64 bytes, over `revocationMessage(identity)`. */
  signature: Uint8Array;
}

/** `"event-map/revoke/v1" 0x00 || identityBundle` */
export const revocationMessage = (identity: PublicIdentity): Uint8Array =>
  concat(context(REVOCATION_CONTEXT), identityBundle(identity));

/** The certificate of the identity these keys belong to. The signing key can make it at any
 * time: it does not have to be extractable. */
export async function createRevocation(keys: IdentityKeys): Promise<RevocationCertificate> {
  const identity = await publicIdentity(keys);
  return { identity, signature: await sign(keys, revocationMessage(identity)) };
}

/**
 * Whether `signature` revokes exactly this identity. A friend's device passes the identity
 * it pinned, never one the server names.
 */
export async function verifyRevocation(
  identity: PublicIdentity,
  signature: Uint8Array,
): Promise<boolean> {
  // `verify` refuses a signature that is not 64 bytes.
  if (identity.signingKey.length !== 32 || identity.encryptionKey.length !== 32) return false;
  return verify(identity.signingKey, revocationMessage(identity), signature);
}

/** The certificate as one line of text, to save in a file or a password manager. */
export function encodeRevocation(certificate: RevocationCertificate): string {
  const { identity, signature } = certificate;
  return (
    REVOCATION_PREFIX +
    base64url(
      concat(
        uuidBytes(identity.identityId),
        identity.signingKey,
        identity.encryptionKey,
        signature,
      ),
    )
  );
}

/**
 * Finds a certificate in text the user pasted or loaded from a file, and checks its
 * signature. Line breaks and spaces inside it do not matter, nor does text around it. Null
 * when there is none, or when it is not valid.
 */
export async function decodeRevocation(text: string): Promise<RevocationCertificate | null> {
  const compact = text.replace(/\s+/g, '');
  const start = compact.indexOf(REVOCATION_PREFIX);
  if (start < 0) return null;
  const encoded = compact.slice(start + REVOCATION_PREFIX.length).slice(0, CERTIFICATE_CHARACTERS);
  if (!/^[A-Za-z0-9_-]{192}$/.test(encoded)) return null;
  const bytes = fromBase64url(encoded);
  if (bytes.length !== CERTIFICATE_BYTES) return null;
  const certificate: RevocationCertificate = {
    identity: {
      identityId: uuidText(bytes.subarray(0, 16)),
      signingKey: bytes.slice(16, 48),
      encryptionKey: bytes.slice(48, 80),
    },
    signature: bytes.slice(80),
  };
  return (await verifyRevocation(certificate.identity, certificate.signature)) ? certificate : null;
}
