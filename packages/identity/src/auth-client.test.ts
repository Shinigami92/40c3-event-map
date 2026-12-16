import { describe, expect, it } from 'vitest';
import { generateIdentity } from '@event-map/crypto';
import { AuthClient } from './auth-client.ts';
import { FriendsClient } from './friends-client.ts';

/** A fetch that never answers, but gives up when its signal aborts, like a browser's. */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });

describe('requests that do not finish', () => {
  it('count as unreachable after the timeout instead of hanging', async () => {
    const auth = new AuthClient({
      baseUrl: '/api',
      origin: 'https://example.org',
      fetch: hangingFetch,
      timeoutMs: 50,
    });
    expect(await auth.register(await generateIdentity())).toBe('unreachable');
    expect(await auth.session()).toBeNull();
    const friends = new FriendsClient({ baseUrl: '/api', fetch: hangingFetch, timeoutMs: 50 });
    expect(await friends.friends()).toEqual({ ok: false, error: 'unreachable' });
  });
});

describe('answers that are not the server JSON', () => {
  it('count as unreachable instead of throwing', async () => {
    const html: typeof fetch = async () =>
      new Response('<html>Bad gateway</html>', { status: 200 });
    const auth = new AuthClient({ baseUrl: '/api', origin: 'https://example.org', fetch: html });
    expect(await auth.login(await generateIdentity())).toBe('unreachable');
    const friends = new FriendsClient({ baseUrl: '/api', fetch: html });
    expect(await friends.friends()).toEqual({ ok: false, error: 'unreachable' });
  });
});
