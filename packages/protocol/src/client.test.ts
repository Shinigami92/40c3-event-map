import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RelayClient, type RelayState, type WebSocketLike } from './index.ts';

const ID = '0b6c3f0e-5f7a-4c1e-9a43-0c5d3e6f7a81';
const SESSION = '7d2e1a9b-3c4f-4e5d-8b6a-1f2e3d4c5b6a';

class FakeSocket implements WebSocketLike {
  sent: string[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop() {
    this.onclose?.({});
  }
}

const welcome = {
  type: 'welcome',
  protocolVersion: 1,
  identityId: ID,
  heartbeatIntervalMs: 5000,
  presenceTtlMs: 15000,
};

function setup(url: () => Promise<string> = async () => 'ws://test/ws') {
  const sockets: FakeSocket[] = [];
  const states: RelayState[] = [];
  const messages: unknown[] = [];
  const client = new RelayClient({
    url,
    createSocket: (u) => {
      const socket = new FakeSocket(u);
      sockets.push(socket);
      return socket;
    },
    onMessage: (m) => messages.push(m),
    onState: (s) => states.push(s),
    random: () => 1,
    sessionId: SESSION,
  });
  return { client, sockets, states, messages };
}

describe('RelayClient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('connects, sends heartbeats and ignores malformed messages', async () => {
    const { client, sockets, states, messages } = setup();
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.send({ type: 'heartbeat' })).toBe(false);
    sockets[0]!.open();
    sockets[0]!.receive(welcome);
    sockets[0]!.receive({ type: 'presence', identityId: 'nope', online: true });
    expect(states).toEqual(['connecting', 'connected']);
    expect(client.session).toEqual({ identityId: ID, sessionId: SESSION });
    expect(messages).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets[0]!.sent).toEqual([
      `{"type":"hello","sessionId":"${SESSION}"}`,
      '{"type":"heartbeat"}',
      '{"type":"heartbeat"}',
    ]);
    expect([client.nextSequence(), client.nextSequence()]).toEqual([1, 2]);
  });

  it('reconnects with exponential backoff and goes on with the same session', async () => {
    const { client, sockets, states } = setup();
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.receive(welcome);
    client.nextSequence();
    sockets[0]!.drop();
    expect(client.state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop(); // refused: next delay doubles
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    sockets[2]!.open();
    sockets[2]!.receive(welcome);
    expect(sockets[2]!.sent).toEqual([`{"type":"hello","sessionId":"${SESSION}"}`]);
    expect(client.session?.sessionId).toBe(SESSION);
    // Recipients know this session: its sequence numbers go on.
    expect(client.nextSequence()).toBe(2);
    expect(states).toEqual(['connecting', 'connected', 'connecting', 'connected']);
  });

  it('retries when signing in fails', async () => {
    let fail = true;
    const { client, sockets } = setup(async () => {
      if (fail) throw new Error('down');
      return 'ws://test/ws';
    });
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(0);
    fail = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
  });

  it('stays offline after stop', async () => {
    const { client, sockets, states } = setup();
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.receive(welcome);
    client.stop();
    expect(sockets[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(states.at(-1)).toBe('offline');
  });
});
