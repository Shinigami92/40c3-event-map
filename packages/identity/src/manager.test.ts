import { describe, expect, it } from 'vitest';
import type { AuthClient, AuthResult } from './auth-client.ts';
import { IdentityManager } from './manager.ts';
import { MemoryIdentityStore } from './store.ts';

/** A stand-in for the server: remembers registered IDs, can go down. */
function fakeAuth() {
  const registered = new Set<string>();
  let session: string | null = null;
  /** `keepsCookie: false`: a browser that drops the session cookie. */
  const state = { up: true, keepsCookie: true };
  const auth = {
    session: async () => (state.up && state.keepsCookie ? session : null),
    register: async (keys: { identityId: string }): Promise<AuthResult> => {
      if (!state.up) return 'unreachable';
      if (registered.has(keys.identityId)) return 'id-taken';
      registered.add(keys.identityId);
      session = keys.identityId;
      return 'ok';
    },
    login: async (keys: { identityId: string }): Promise<AuthResult> => {
      if (!state.up) return 'unreachable';
      if (!registered.has(keys.identityId)) return 'unknown-identity';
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
