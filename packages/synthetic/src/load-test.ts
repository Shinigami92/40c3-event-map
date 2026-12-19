/**
 * Load test of the relay (SPEC.md §19): many synthetic clients in groups of friends, each
 * sending an update to its group every second, as the app does while open.
 *
 *   pnpm load-test                       # builds and starts a local release server
 *   pnpm load-test --clients 4000 --duration 300
 *   pnpm load-test --url http://staging:8080 --origin https://staging.example.org
 *
 * Identities and friendships come from the development routes (`dev-auth`), so it runs
 * against a local or staging server, never production: registering thousands of real
 * identities from one address would hit the rate limits, as it should. The server's own
 * work (WebSockets, authorization, relaying, held positions) is the same as in a release
 * build. Envelopes carry random bytes of an envelope's exact length, never positions: the
 * relay cannot tell them from real ones, and the generator is not slowed down by encrypting.
 * The smoke test is what exercises the encryption.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { base64url, LOCATION_CIPHERTEXT_BYTES } from '@event-map/crypto';
import {
  PROTOCOL_VERSION,
  RelayClient,
  type EncryptedLocationEnvelope,
  type RejectCode,
} from '@event-map/protocol';
import { nodeSocket } from './client.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    origin: { type: 'string', default: 'http://localhost:3040' },
    clients: { type: 'string', default: '2000' },
    group: { type: 'string', default: '6' },
    duration: { type: 'string', default: '120' },
    interval: { type: 'string', default: '1000' },
    ramp: { type: 'string', default: '200' },
    'max-p95': { type: 'string', default: '500' },
    'min-delivery': { type: 'string', default: '0.99' },
  },
});
const CLIENTS = Number(values.clients);
const GROUP = Math.max(2, Number(values.group));
const DURATION_S = Number(values.duration);
const INTERVAL_MS = Number(values.interval);
const RAMP_PER_S = Number(values.ramp);
const ORIGIN = values.origin!;

// ------------------------------------------------------------------ server

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

let server: ChildProcess | null = null;
let serverLog = '';
let baseUrl = values.url?.replace(/\/$/, '');
if (!baseUrl) {
  console.log('Building the server (release, dev-auth) …');
  const build = spawnSync(
    'cargo',
    ['build', '--release', '--locked', '-p', 'event-map-server', '--features', 'dev-auth'],
    { stdio: 'inherit' },
  );
  if (build.status !== 0) process.exit(build.status ?? 1);
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn('target/release/event-map-server', {
    env: {
      ...process.env,
      BIND_ADDR: `127.0.0.1:${port}`,
      ALLOWED_ORIGINS: ORIGIN,
      RUST_LOG: 'info',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (chunk: Buffer) => (serverLog = (serverLog + chunk.toString()).slice(-20_000));
  server.stdout!.on('data', keep);
  server.stderr!.on('data', keep);
  const deadline = Date.now() + 10_000;
  while (
    !(await fetch(`${baseUrl}/health`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (Date.now() > deadline) throw new Error(`server did not start:\n${serverLog}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const wsBase = baseUrl.replace(/^http/, 'ws');

/** The server's resident memory and CPU, when it runs here. */
function serverUsage(): { rssMb: number; cpu: number } | null {
  if (!server?.pid) return null;
  const ps = spawnSync('ps', ['-o', 'rss=,%cpu=', '-p', String(server.pid)], {
    encoding: 'utf8',
  });
  const [rss, cpu] = ps.stdout.trim().split(/\s+/).map(Number);
  return rss === undefined || cpu === undefined ? null : { rssMb: rss / 1024, cpu };
}

// ------------------------------------------------------------------ identities

async function post<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status === 404) {
    throw new Error(`${path} missing: the server needs --features dev-auth`);
  }
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** Runs `tasks` with at most `limit` at once. */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]!();
      }
    }),
  );
  return results;
}

interface Client {
  id: string;
  token: string;
  friends: string[];
  relay: RelayClient | null;
  timer: ReturnType<typeof setInterval> | null;
}

console.log(`Server ${baseUrl}`);
console.log(`Creating ${CLIENTS} identities in groups of ${GROUP} …`);
const clients: Client[] = await pool(
  Array.from({ length: CLIENTS }, () => async () => {
    const created = await post<{ identityId: string; token: string }>('/dev/identities', {});
    return { id: created.identityId, token: created.token, friends: [], relay: null, timer: null };
  }),
  32,
);
const pairs: [Client, Client][] = [];
for (let start = 0; start < clients.length; start += GROUP) {
  const group = clients.slice(start, start + GROUP);
  for (const a of group) {
    a.friends = group.filter((b) => b !== a).map((b) => b.id);
    for (const b of group) if (a.id < b.id) pairs.push([a, b]);
  }
}
await pool(
  pairs.map(
    ([a, b]) =>
      () =>
        post('/dev/friendships', { a: a.id, b: b.id }),
  ),
  32,
);
console.log(`${pairs.length} friendships`);

// ------------------------------------------------------------------ measurements

/** Delivery latency histogram in 1 ms buckets up to 10 s. */
const latency = new Uint32Array(10_001);
const stats = {
  updates: 0,
  envelopesSent: 0,
  delivered: 0,
  held: 0,
  rejected: {} as Partial<Record<RejectCode, number>>,
  problems: 0,
  connects: 0,
};
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

function percentile(p: number): number {
  const total = latency.reduce((sum, n) => sum + n, 0);
  if (!total) return NaN;
  let seen = 0;
  for (let ms = 0; ms < latency.length; ms++) {
    seen += latency[ms]!;
    if (seen >= total * p) return ms;
  }
  return latency.length - 1;
}

function report(label: string) {
  const connected = clients.filter((c) => c.relay?.state === 'connected').length;
  const usage = serverUsage();
  const ratio = stats.envelopesSent ? stats.delivered / stats.envelopesSent : NaN;
  console.log(
    `${label} connected ${connected}/${CLIENTS}, updates ${stats.updates}, ` +
      `delivered ${(ratio * 100).toFixed(2)} %, latency p50 ${percentile(0.5)} ms ` +
      `p95 ${percentile(0.95)} ms p99 ${percentile(0.99)} ms` +
      (usage ? `, server ${usage.rssMb.toFixed(0)} MB ${usage.cpu.toFixed(0)} % CPU` : '') +
      `, generator lag p99 ${(loopDelay.percentile(99) / 1e6).toFixed(0)} ms`,
  );
}

// ------------------------------------------------------------------ clients

/** As long as a location envelope's ciphertext (docs/CRYPTOGRAPHY.md, "Location envelope"). */
const randomCiphertext = () =>
  base64url(crypto.getRandomValues(new Uint8Array(LOCATION_CIPHERTEXT_BYTES)));
/** No location key: nobody opens these. */
const NO_KEY = '00000000-0000-0000-0000-000000000000';

function sendUpdate(client: Client) {
  const relay = client.relay!;
  const session = relay.session;
  if (!session) return;
  const now = Date.now();
  const envelopes: EncryptedLocationEnvelope[] = client.friends.map((recipient) => ({
    protocolVersion: PROTOCOL_VERSION,
    senderId: client.id,
    recipientId: recipient,
    sessionId: session.sessionId,
    sequence: relay.nextSequence(),
    timestamp: now,
    retainUntil: now + 60 * 60_000,
    ciphertext: randomCiphertext(),
    keyId: NO_KEY,
  }));
  if (relay.send({ type: 'location', envelopes })) {
    stats.updates++;
    stats.envelopesSent += envelopes.length;
  }
}

function start(client: Client) {
  client.relay = new RelayClient({
    url: async () => `${wsBase}/ws?token=${encodeURIComponent(client.token)}`,
    createSocket: (url) => nodeSocket(url, ORIGIN),
    onMessage: (message) => {
      if (message.type === 'welcome') stats.connects++;
      else if (message.type === 'rejected') {
        stats.rejected[message.code] = (stats.rejected[message.code] ?? 0) + 1;
      } else if (message.type === 'location') {
        if (message.held) return void stats.held++;
        stats.delivered++;
        const ms = Math.max(0, Date.now() - message.envelope.timestamp);
        latency[Math.min(ms, latency.length - 1)]!++;
      }
    },
    onProblem: () => stats.problems++,
  });
  client.relay.start();
  // Each client on its own phase, as phones would be.
  setTimeout(() => {
    client.timer = setInterval(() => sendUpdate(client), INTERVAL_MS);
  }, Math.random() * INTERVAL_MS);
}

console.log(`Connecting ${RAMP_PER_S} clients per second …`);
const started = Date.now();
for (let i = 0; i < clients.length; i++) {
  start(clients[i]!);
  if ((i + 1) % RAMP_PER_S === 0) await new Promise((resolve) => setTimeout(resolve, 1000));
}
const rampSeconds = (Date.now() - started) / 1000;
console.log(`All started after ${rampSeconds.toFixed(1)} s; measuring for ${DURATION_S} s`);
// Measure the steady state only.
latency.fill(0);
Object.assign(stats, { updates: 0, envelopesSent: 0, delivered: 0, held: 0, rejected: {} });
loopDelay.reset();

const reporter = setInterval(
  () => report(`[${Math.round((Date.now() - started) / 1000)} s]`),
  10_000,
);
await new Promise((resolve) => setTimeout(resolve, DURATION_S * 1000));
clearInterval(reporter);
for (const client of clients) if (client.timer) clearInterval(client.timer);
// Let the last updates arrive.
await new Promise((resolve) => setTimeout(resolve, 2000));
report('Result:');
const rejected = Object.entries(stats.rejected);
console.log(
  `Rejected: ${rejected.length ? rejected.map(([code, n]) => `${code} ${n}`).join(', ') : 'none'}; ` +
    `connection problems ${stats.problems}; reconnects ${stats.connects - CLIENTS}`,
);

let drainNote = '';
if (server) {
  // Shut the server down with the clients still connected: the drain closes them.
  const stopping = Date.now();
  const exited = new Promise((resolve) => server!.once('exit', resolve));
  server.kill('SIGTERM');
  await exited;
  drainNote = `Server stopped ${Date.now() - stopping} ms after SIGTERM: ${
    serverLog
      .split('\n')
      .find((line) => line.includes('closed WebSocket connections'))
      // Without the terminal colours of the log.
      ?.replace(/\x1b\[[0-9;]*m/g, '')
      .trim() ?? 'no drain line in its log'
  }`;
  console.log(drainNote);
}
for (const client of clients) client.relay?.stop();

const p95 = percentile(0.95);
const ratio = stats.envelopesSent ? stats.delivered / stats.envelopesSent : 0;
const passed =
  ratio >= Number(values['min-delivery']) && p95 <= Number(values['max-p95']) && !rejected.length;
console.log(passed ? 'PASSED' : 'FAILED (thresholds: --min-delivery, --max-p95, no rejections)');
process.exit(passed ? 0 : 1);
