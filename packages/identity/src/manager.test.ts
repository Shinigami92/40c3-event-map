import { generateIdentity, publicIdentity, sign, verify } from '@event-map/crypto';
import { describe, expect, it } from 'vitest';
import type { AuthClient, AuthResult } from './auth-client.ts';
import { IdentityManager } from './manager.ts';
import { MemoryIdentityStore, type StoredIdentity } from './store.ts';

/** A stand-in for the server: remembers registered IDs, can go down. */
function fakeAuth() {
  const registered = new Set<string>();
  let session: string | null = null;
  /** `keepsCookie: false`: a browser that drops the session cookie. */
  const state = { up: true, keepsCookie: true, revoked: false };
  const auth = {
    session: async () => (state.up && state.keepsCookie ? session : null),
    register: async (keys: { identityId: string }): Promise<AuthResult> => {
      if (!state.up) return 'unreachable';
      if (state.revoked) return 'revoked';
      if (registered.has(keys.identityId)) return 'id-taken';
      registered.add(keys.identityId);
      session = keys.identityId;
      return 'ok';
    },
    login: async (keys: { identityId: string }): Promise<AuthResult> => {
      if (!state.up) return 'unreachable';
      if (state.revoked || !registered.has(keys.identityId)) return 'unknown-identity';
      session = keys.identityId;
      return 'ok';
    },
    logout: async () => {
      session = null;
    },
    deleteIdentity: async () => {
      if (!state.up) return 'unreachable';
      if (!session) return 'rejected';
      registered.delete(session);
      session = null;
      return 'ok';
    },
  };
  return {
    auth: auth as unknown as AuthClient,
    state,
    registered,
    forgetAll: () => registered.clear(),
  };
}

describe('IdentityManager', () => {
  it('needs the no-recovery acknowledgement and refuses a second identity', async () => {
    const manager = new IdentityManager(new MemoryIdentityStore(), fakeAuth().auth);
    await expect(manager.create(false as unknown as true)).rejects.toThrow();
    await manager.create(true);
    await expect(manager.create(true)).rejects.toThrow();
  });

  it('keeps the keys when the server is down and registers later', async () => {
    const server = fakeAuth();
    server.state.up = false;
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, server.auth);
    const { identity, state } = await manager.create(true);
    expect(state).toBe('offline');
    expect(await store.load()).toMatchObject({
      identityId: identity.identityId,
      registered: false,
    });

    server.state.up = true;
    expect(await manager.connect()).toBe('signed-in');
    expect((await store.load())!.registered).toBe(true);
  });

  it('registers again when the server forgot the identity (in-memory server restart)', async () => {
    const server = fakeAuth();
    const manager = new IdentityManager(new MemoryIdentityStore(), server.auth);
    await manager.create(true);
    await server.auth.logout();
    server.forgetAll();
    expect(await manager.connect()).toBe('signed-in');
  });

  it('says so when the identity was revoked, and keeps the keys on the device', async () => {
    const server = fakeAuth();
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, server.auth);
    await manager.create(true);
    // Revoked with the code from elsewhere: the server ends the session and forgets the ID.
    await server.auth.logout();
    server.state.revoked = true;
    expect(await manager.connect()).toBe('revoked');
    expect(await store.load()).not.toBeNull();
    expect(await manager.delete()).toBe('rejected');
  });

  it('reports a session the browser did not keep, instead of signed in', async () => {
    const server = fakeAuth();
    server.state.keepsCookie = false;
    const manager = new IdentityManager(new MemoryIdentityStore(), server.auth);
    const { state } = await manager.create(true);
    expect(state).toBe('no-session');
    expect(await manager.connect()).toBe('no-session');
  });

  it('forgets the identity on request', async () => {
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, fakeAuth().auth);
    await manager.create(true);
    await manager.forget();
    expect(await store.load()).toBeNull();
    expect(await manager.connect()).toBe('none');
  });
});

describe('IdentityManager.delete', () => {
  it('deletes on the server first, then on the device', async () => {
    const server = fakeAuth();
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, server.auth);
    const { identity } = await manager.create(true);
    expect(await manager.delete()).toBe('deleted');
    expect(server.registered.has(identity.identityId)).toBe(false);
    expect(await store.load()).toBeNull();
  });

  it('keeps the keys when the server cannot be reached', async () => {
    const server = fakeAuth();
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, server.auth);
    await manager.create(true);
    server.state.up = false;
    expect(await manager.delete()).toBe('unreachable');
    expect(await store.load()).not.toBeNull();
    server.state.up = true;
    expect(await manager.delete()).toBe('deleted');
  });

  it('fails loudly when the storage keeps nothing', async () => {
    const forgetful = new MemoryIdentityStore();
    forgetful.save = async () => {};
    const manager = new IdentityManager(forgetful, fakeAuth().auth);
    await expect(manager.create(true)).rejects.toThrow(/did not keep the identity/);
  });
});

describe('the signing key', () => {
  /** An identity as created before the signing key was non-extractable. */
  async function extractable(): Promise<StoredIdentity> {
    const keys = await generateIdentity();
    const signing = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    return { ...keys, signing, createdAt: 1, registered: true };
  }

  it('cannot be exported from a new identity', async () => {
    const manager = new IdentityManager(new MemoryIdentityStore(), fakeAuth().auth);
    const { identity } = await manager.create(true);
    expect(identity.signing.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', identity.signing.privateKey)).rejects.toThrow();
  });

  it('is locked once in an older identity, keeping the same key', async () => {
    const store = new MemoryIdentityStore();
    const old = await extractable();
    await store.save(old);
    const loaded = (await new IdentityManager(store, fakeAuth().auth).load())!;
    expect(loaded.signing.privateKey.extractable).toBe(false);
    expect((await store.load())!.signing.privateKey.extractable).toBe(false);
    expect(await publicIdentity(loaded)).toEqual(await publicIdentity(old));
    const message = new Uint8Array([1, 2, 3]);
    const { signingKey } = await publicIdentity(old);
    expect(await verify(signingKey, message, await sign(loaded, message))).toBe(true);
  });

  it('stays as it was where the browser cannot keep the locked key', async () => {
    // Like Safari on iOS with X25519 CryptoKeys: the write succeeds, the key reads back null.
    const store = new MemoryIdentityStore();
    const save = store.save.bind(store);
    store.save = async (identity) =>
      save(
        identity.signing.privateKey.extractable
          ? identity
          : { ...identity, signing: null as unknown as CryptoKeyPair },
      );
    const old = await extractable();
    await save(old);
    const manager = new IdentityManager(store, fakeAuth().auth);
    await expect(manager.load()).resolves.toBe(old);
    expect(await store.load()).toBe(old);
  });
});
