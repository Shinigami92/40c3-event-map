import { describe, expect, it } from 'vitest';
import type { AuthClient, AuthResult } from './auth-client.ts';
import { IdentityManager } from './manager.ts';
import { MemoryIdentityStore } from './store.ts';

/** A stand-in for the server: remembers registered IDs, can go down. */
function fakeAuth() {
  const registered = new Set<string>();
  let session: string | null = null;
  const state = { up: true };
  const auth = {
    session: async () => (state.up ? session : null),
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

  it('forgets the identity on request', async () => {
    const store = new MemoryIdentityStore();
    const manager = new IdentityManager(store, fakeAuth().auth);
    await manager.create(true);
    await manager.forget();
    expect(await store.load()).toBeNull();
    expect(await manager.connect()).toBe('none');
  });
});
