import { describe, expect, it } from 'vitest';
import { AuthClient } from './auth-client.ts';
import { IdentityManager } from './manager.ts';
import { MemoryIdentityStore } from './store.ts';

/*
 * Registration and sign-in against the real server (`pnpm test:server` starts one). Node's
 * fetch keeps no cookies and sends no Origin, so this plays the browser's part.
 */
const SERVER = process.env['EVENT_MAP_SERVER_URL'];
const ORIGIN = 'http://localhost:3040';

/** A minimal browser: one cookie jar, the page's Origin on every request. */
function browser(): typeof fetch {
  const jar = new Map<string, string>();
  return async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const response = await fetch(input, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const [name, value] = pair!.split('=') as [string, string];
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return response;
  };
}

const client = (fetchImpl = browser()) =>
  new AuthClient({ baseUrl: SERVER!, origin: ORIGIN, fetch: fetchImpl });

describe.skipIf(!SERVER)('identity against the real server', () => {
  it('creates, signs in again on another browser session and signs out', async () => {
    const store = new MemoryIdentityStore();
    const first = new IdentityManager(store, client());
    const { identity, state } = await first.create(true);
    expect(state).toBe('signed-in');
    expect((await store.load())!.registered).toBe(true);

    // Same keys, fresh browser (no cookie): signs in with a new challenge.
    const auth = client();
    expect(await auth.session()).toBeNull();
    const second = new IdentityManager(store, auth);
    expect(await second.connect()).toBe('signed-in');
    expect(await auth.session()).toBe(identity.identityId);

    await second.signOut();
    expect(await auth.session()).toBeNull();
  });

  it('deletes the identity on the server', async () => {
    const store = new MemoryIdentityStore();
    const auth = client();
    const manager = new IdentityManager(store, auth);
    const { identity } = await manager.create(true);
    expect(await manager.delete()).toBe('deleted');
    expect(await store.load()).toBeNull();
    expect(await auth.session()).toBeNull();
    // The keys no longer sign in: the server forgot them.
    expect(await client().login(identity)).toBe('unknown-identity');
  });

  it('cannot sign in as someone else or take their ID', async () => {
    const victim = new MemoryIdentityStore();
    const { identity } = await new IdentityManager(victim, client()).create(true);

    // Mallory has her own keys but claims the victim's identity ID.
    const mallory = new MemoryIdentityStore();
    await new IdentityManager(mallory, client()).create(true);
    const stolen = {
      ...(await mallory.load())!,
      identityId: identity.identityId,
      registered: true,
    };
    await mallory.save(stolen);
    expect(await new IdentityManager(mallory, client()).connect()).toBe('rejected');
  });
});
