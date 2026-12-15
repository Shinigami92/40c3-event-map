import { concat, context, lengthPrefixed, uuidBytes } from './encoding.ts';
import { identityBundle, type PublicIdentity } from './identity.ts';

/*
 * What the client signs to register and to sign in (docs/CRYPTOGRAPHY.md,
 * "Authentication"). The server rebuilds the same bytes; see apps/server/src/auth.rs.
 */

/** `"event-map/register/v1" 0x00 || len(origin) || origin || nonce (32) || identityBundle` */
export function registerMessage(
  origin: string,
  nonce: Uint8Array,
  identity: PublicIdentity,
): Uint8Array {
  if (nonce.length !== 32) throw new Error('nonce must be 32 bytes');
  return concat(
    context('event-map/register/v1'),
    lengthPrefixed(origin),
    nonce,
    identityBundle(identity),
  );
}

/** `"event-map/login/v1" 0x00 || len(origin) || origin || nonce (32) || identityId (16)` */
export function loginMessage(origin: string, nonce: Uint8Array, identityId: string): Uint8Array {
  if (nonce.length !== 32) throw new Error('nonce must be 32 bytes');
  return concat(
    context('event-map/login/v1'),
    lengthPrefixed(origin),
    nonce,
    uuidBytes(identityId),
  );
}
