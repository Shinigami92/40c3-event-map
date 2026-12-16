import { describe, expect, it } from 'vitest';
import { generateIdentity, publicIdentity, sign, verify } from '@event-map/crypto';
import { fromRecord, toRecord, type StoredIdentity } from './store.ts';

async function agree(a: CryptoKey, b: CryptoKey) {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: b }, a, 256));
}

describe('the stored identity record', () => {
  it('keeps no X25519 CryptoKey and gives back working keys', async () => {
    const identity: StoredIdentity = {
      ...(await generateIdentity()),
      createdAt: 1,
      registered: true,
    };
    const record = await toRecord(identity);
    // Safari on iOS reads X25519 CryptoKeys back from IndexedDB as null.
    expect(record.encryption).toBeUndefined();
    expect(record.signing.privateKey).toBeInstanceOf(CryptoKey);

    // IndexedDB stores a structured clone.
    const loaded = await fromRecord(structuredClone(record));
    expect(await publicIdentity(loaded)).toEqual(await publicIdentity(identity));
    expect(loaded.encryption.privateKey.extractable).toBe(true);
    const other = await generateIdentity();
    expect(await agree(loaded.encryption.privateKey, other.encryption.publicKey)).toEqual(
      await agree(other.encryption.privateKey, identity.encryption.publicKey),
    );
    const message = new Uint8Array([1, 2, 3]);
    const pub = await publicIdentity(identity);
    expect(await verify(pub.signingKey, message, await sign(loaded, message))).toBe(true);
    expect({ ...loaded, signing: null, encryption: null }).toEqual({
      ...identity,
      signing: null,
      encryption: null,
    });
  });

  it('reads records written before, with the key pair itself', async () => {
    const identity: StoredIdentity = {
      ...(await generateIdentity()),
      createdAt: 1,
      registered: false,
    };
    expect(await fromRecord(identity)).toEqual(identity);
  });
});
