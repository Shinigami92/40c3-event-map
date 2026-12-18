import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServerMessage } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import { browserFetch, Inbox } from './client.ts';

const presence = (online: boolean): ServerMessage => ({
  type: 'presence',
  identityId: '00000000-0000-4000-8000-000000000001',
  online,
});

describe('Inbox', () => {
  it('finds a message that came before or comes later, from an index on', async () => {
    const inbox = new Inbox();
    inbox.push(presence(true));
    expect(await inbox.waitFor((m) => m.type === 'presence', 10)).toEqual(presence(true));
    expect(await inbox.waitFor((m) => m.type === 'presence', 10, 1)).toBeNull();
    setTimeout(() => inbox.push(presence(false)), 20);
    const later = inbox.waitFor((m) => m.type === 'presence' && !m.online, 1_000, 1);
    expect(await later).toEqual(presence(false));
  });
});

describe('browserFetch', () => {
  it('keeps cookies per jar, sends the origin and forgets deleted cookies', async () => {
    const seen: { origin?: string; cookie?: string }[] = [];
    const server = createServer((request, response) => {
      seen.push({
        ...(request.headers.origin && { origin: request.headers.origin }),
        ...(request.headers.cookie && { cookie: request.headers.cookie }),
      });
      if (request.url === '/set') response.setHeader('set-cookie', '__Host-session=abc; Secure');
      if (request.url === '/clear') response.setHeader('set-cookie', '__Host-session=; Max-Age=0');
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const one = browserFetch('https://map.example.org');
      const two = browserFetch('https://map.example.org');
      await one(`${base}/set`);
      await one(`${base}/next`);
      await two(`${base}/next`);
      expect(one.cookies()).toBe('__Host-session=abc');
      await one(`${base}/clear`);
      await one(`${base}/after`);
      expect(seen).toEqual([
        { origin: 'https://map.example.org' },
        { origin: 'https://map.example.org', cookie: '__Host-session=abc' },
        { origin: 'https://map.example.org' },
        { origin: 'https://map.example.org', cookie: '__Host-session=abc' },
        { origin: 'https://map.example.org' },
      ]);
    } finally {
      server.close();
    }
  });
});
