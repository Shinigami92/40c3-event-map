import { buffer, fromBase64url } from './encoding.ts';
import type { IdentityKeys } from './identity.ts';

export { sealWithEphemeral } from './hpke.ts';
export { sealLocationWithEphemeral } from './location.ts';
export { sealProfileWithEphemeral } from './profile.ts';

/*
 * Deterministic keys for test vectors only: private keys from fixed 32-byte seeds. Real
 * identities always come from `generateIdentity`.
 */

const PKCS8_PREFIX = {
  Ed25519: Uint8Array.from([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
  ]),
  X25519: Uint8Array.from([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
  ]),
};

async function keyPairFromSeed(name: 'Ed25519' | 'X25519', seed: Uint8Array) {
  const pkcs8 = new Uint8Array([...PKCS8_PREFIX[name], ...seed]);
  const usages: KeyUsage[] = name === 'Ed25519' ? ['sign'] : ['deriveBits'];
  const privateKey = await crypto.subtle.importKey('pkcs8', buffer(pkcs8), { name }, true, usages);
  // Web Crypto derives the public key when exporting the private key as JWK.
  const jwk = await crypto.subtle.exportKey('jwk', privateKey);
  const publicKey = await crypto.subtle.importKey(
    'raw',
    buffer(fromBase64url(jwk.x!)),
    { name },
    true,
    name === 'Ed25519' ? ['verify'] : [],
  );
  return { privateKey, publicKey } as CryptoKeyPair;
}

/** An X25519 key pair (a location key) from a fixed private key. */
export const x25519FromSeed = (seed: Uint8Array) => keyPairFromSeed('X25519', seed);

export async function identityFromSeeds(
  identityId: string,
  signingSeed: Uint8Array,
  encryptionSeed: Uint8Array,
): Promise<IdentityKeys> {
  return {
    identityId,
    signing: await keyPairFromSeed('Ed25519', signingSeed),
    encryption: await keyPairFromSeed('X25519', encryptionSeed),
  };
}
