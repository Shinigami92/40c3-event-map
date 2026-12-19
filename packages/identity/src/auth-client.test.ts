import { describe, expect, it } from 'vitest';
import { base64url, createRevocation, generateIdentity } from '@event-map/crypto';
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

describe('revoking', () => {
  const answering = (status: number) => {
    const requests: { url: string; body: unknown }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(null, { status });
    };
    const auth = new AuthClient({ baseUrl: '/api', origin: 'https://example.org', fetch: fetcher });
    return { auth, requests };
  };

  it('sends the whole certificate, without a session, and reads the answer', async () => {
    const keys = await generateIdentity();
    const certificate = await createRevocation(keys);
    const { auth, requests } = answering(204);
    expect(await auth.revoke(certificate)).toBe('ok');
    expect(requests).toEqual([
      {
        url: '/api/auth/revoke',
        body: {
          identityId: keys.identityId,
          signingKey: base64url(certificate.identity.signingKey),
          encryptionKey: base64url(certificate.identity.encryptionKey),
          signature: base64url(certificate.signature),
        },
      },
    ]);
    const answers = { 404: 'unknown', 400: 'invalid', 401: 'invalid', 422: 'invalid' } as const;
    for (const [status, result] of Object.entries(answers)) {
      expect(await answering(Number(status)).auth.revoke(certificate), status).toBe(result);
    }
    for (const status of [429, 500, 503]) {
      expect(await answering(status).auth.revoke(certificate), String(status)).toBe('unreachable');
    }
    const down = new AuthClient({
      baseUrl: '/api',
      origin: 'https://example.org',
      fetch: async () => Promise.reject(new TypeError('offline')),
    });
    expect(await down.revoke(certificate)).toBe('unreachable');
  });

  it('is what a registration is told about a revoked identity', async () => {
    const statuses = [200, 410];
    const fetcher: typeof fetch = async (input) =>
      String(input).endsWith('/auth/challenge')
        ? Response.json({ challengeId: 'c', nonce: base64url(new Uint8Array(32)), expiresInMs: 1 })
        : new Response(null, { status: statuses.pop()! });
    const auth = new AuthClient({ baseUrl: '/api', origin: 'https://example.org', fetch: fetcher });
    expect(await auth.register(await generateIdentity())).toBe('revoked');
  });
});
