import type { FriendEvent } from '@event-map/positioning';
import {
  PROTOCOL_VERSION,
  RelayClient,
  type EncryptedLocationEnvelope,
  type RejectCode,
  type RelayState,
  type ServerMessage,
  type WebSocketLike,
} from '@event-map/protocol';
import { decodeDevPayload, encodeDevPayload } from './dev-payload.ts';

const NO_KEY = '00000000-0000-0000-0000-000000000000';
import type { Friendship, OutgoingEvent, Simulation } from './simulation.ts';

/*
 * Drives a simulation through the real server (SPEC.md §8.3): every simulated attendee
 * gets a synthetic identity and its own WebSocket client, this device gets one too, and
 * friend events reach the app only through the server.
 *
 * Development only. It needs a server built with `dev-auth` (synthetic identities over
 * HTTP) and sends positions UNENCRYPTED (see dev-payload.ts) until the crypto design
 * exists.
 *
 * The server checks message ages against its own clock, so the simulation must run in
 * real time; simulated times are shifted to wall-clock time on the way out and back.
 */

export interface RealServerOptions {
  sim: Simulation;
  /** HTTP base URL of the server, for example `http://localhost:3040/api`. */
  baseUrl: string;
  createSocket: (url: string) => WebSocketLike;
  /** Friend events as they arrive at this device. */
  onEvent: (event: FriendEvent) => void;
  onConnection?: (state: RelayState) => void;
  fetch?: typeof fetch;
  /** The server's clock (default `Date.now`). */
  wallClock?: () => number;
  /** For identities (default `crypto.randomUUID`). */
  randomUUID?: () => string;
}

export interface RealServerStats {
  /** Messages the attendees' clients sent. */
  sent: number;
  /** Positions that reached this device. */
  delivered: number;
  /** Of those, held last known positions. */
  held: number;
  /** Refused by the server, by reason. */
  rejected: Partial<Record<RejectCode, number>>;
  /** Not from a known friend, or not a development payload. */
  ignored: number;
}

export interface RealServerSnapshot {
  baseUrl: string;
  viewer: { state: RelayState; identityId: string };
  attendees: number;
  attendeesConnected: number;
  stats: RealServerStats;
  /** The latest connection problem, for the panel. */
  lastProblem: string | null;
}

interface AttendeeClient {
  identityId: string;
  client: RelayClient;
  /** Sent `stopSharing`; the next position needs `startSharing` first. */
  stopped: boolean;
  /** The friendship with this device as the server was last told. */
  friendship: Friendship;
}

export class RealServerBridge {
  readonly viewerId: string;
  #options: RealServerOptions;
  #fetch: typeof fetch;
  #sim: Simulation;
  /** Simulated time minus wall-clock time. */
  #offset: number;
  #viewer: RelayClient;
  #attendees = new Map<string, AttendeeClient>();
  #byIdentity = new Map<string, string>();
  #unsubscribe: (() => void)[];
  #stats: RealServerStats = { sent: 0, delivered: 0, held: 0, rejected: {}, ignored: 0 };
  #lastProblem: string | null = null;

  constructor(options: RealServerOptions) {
    if (options.sim.transport !== 'external') {
      throw new Error('the simulation must use the external transport');
    }
    this.#options = options;
    this.#sim = options.sim;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#offset = this.#sim.now - (options.wallClock ?? Date.now)();
    this.viewerId = (options.randomUUID ?? (() => crypto.randomUUID()))();
    this.#viewer = new RelayClient({
      url: () => this.#signIn(this.viewerId),
      createSocket: options.createSocket,
      onMessage: (message) => this.#viewerMessage(message),
      onState: (state) => {
        this.#sim.setExternalConnected(null, state === 'connected');
        options.onConnection?.(state);
      },
      onProblem: (reason) => (this.#lastProblem = `this device: ${reason}`),
    });
    this.#unsubscribe = [
      this.#sim.onOutgoing((id, event) => this.#outgoing(id, event)),
      this.#sim.onDeviceNetwork((id, online) => this.#deviceNetwork(id, online)),
      this.#sim.onRosterChange(() => this.#syncRoster()),
    ];
    this.#syncRoster();
    if (this.#sim.network().viewer.online) this.#viewer.start();
  }

  snapshot(): RealServerSnapshot {
    const clients = [...this.#attendees.values()];
    return {
      baseUrl: this.#options.baseUrl,
      viewer: { state: this.#viewer.state, identityId: this.viewerId },
      attendees: clients.length,
      attendeesConnected: clients.filter((a) => a.client.state === 'connected').length,
      stats: { ...this.#stats, rejected: { ...this.#stats.rejected } },
      lastProblem: this.#lastProblem,
    };
  }

  dispose(): void {
    for (const stop of this.#unsubscribe) stop();
    this.#viewer.stop();
    for (const { client } of this.#attendees.values()) client.stop();
    this.#attendees.clear();
  }

  // ------------------------------------------------------------ identities

  async #post(path: string, body: object): Promise<Response> {
    const response = await this.#fetch(`${this.#options.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`${path}: HTTP ${response.status}`);
    }
    return response;
  }

  /** Creates the identity if the server does not know it (first start or restart). */
  async #ensure(identityId: string): Promise<string> {
    const response = await this.#post('/dev/identities', { identityId });
    if (!response.ok) {
      throw new Error('/dev/identities missing: start the server with --features dev-auth');
    }
    const { token } = (await response.json()) as { token: string };
    return token;
  }

  /** Tells the server about the friendship with this device (none: nothing to tell). */
  async #befriend(identityId: string, friendship: Friendship): Promise<void> {
    if (friendship === 'none') return;
    await this.#post('/dev/friendships', {
      a: this.viewerId,
      b: identityId,
      verified: friendship === 'verified',
    });
  }

  /** Signs in, re-creating identities and the friendship a server restart lost. */
  async #signIn(identityId: string): Promise<string> {
    if (identityId !== this.viewerId) await this.#ensure(this.viewerId);
    const token = await this.#ensure(identityId);
    const attendee = this.#attendees.get(this.#byIdentity.get(identityId) ?? '');
    if (attendee) await this.#befriend(identityId, attendee.friendship);
    const base = this.#options.baseUrl.replace(/^http/, 'ws');
    return `${base}/ws?token=${encodeURIComponent(token)}`;
  }

  // ------------------------------------------------------------ attendees

  #syncRoster() {
    const present = new Map(this.#sim.snapshot().map((a) => [a.id, a]));
    for (const [id, attendee] of this.#attendees) {
      if (present.has(id)) continue;
      attendee.client.stop();
      this.#attendees.delete(id);
      this.#byIdentity.delete(attendee.identityId);
    }
    for (const [id, snapshot] of present) {
      const known = this.#attendees.get(id);
      if (known) {
        // Accepted an invitation, or compared the safety number (scenario 12).
        if (known.friendship !== snapshot.friendship) {
          known.friendship = snapshot.friendship;
          this.#befriend(known.identityId, snapshot.friendship).catch(
            (error: unknown) => (this.#lastProblem = `${snapshot.name}: ${String(error)}`),
          );
        }
        continue;
      }
      const identityId = (this.#options.randomUUID ?? (() => crypto.randomUUID()))();
      const client = new RelayClient({
        url: () => this.#signIn(identityId),
        createSocket: this.#options.createSocket,
        onMessage: (message) => this.#count(message),
        onState: (state) => this.#sim.setExternalConnected(id, state === 'connected'),
        onProblem: (reason) => (this.#lastProblem = `${snapshot.name}: ${reason}`),
      });
      this.#attendees.set(id, {
        identityId,
        client,
        stopped: false,
        friendship: snapshot.friendship,
      });
      this.#byIdentity.set(identityId, id);
      if (snapshot.online) client.start();
    }
  }

  #deviceNetwork(attendeeId: string | null, online: boolean) {
    const client = attendeeId === null ? this.#viewer : this.#attendees.get(attendeeId)?.client;
    if (online) client?.start();
    else client?.stop();
  }

  #outgoing(attendeeId: string, event: OutgoingEvent) {
    const attendee = this.#attendees.get(attendeeId);
    const session = attendee?.client.session;
    if (!attendee || !session) return;
    const { client } = attendee;
    if (event.kind === 'stopped') {
      if (client.send({ type: 'stopSharing' })) {
        attendee.stopped = true;
        this.#stats.sent++;
      }
      return;
    }
    if (attendee.stopped && client.send({ type: 'startSharing' })) attendee.stopped = false;
    const { position, retainUntil } = event;
    const envelope: EncryptedLocationEnvelope = {
      protocolVersion: PROTOCOL_VERSION,
      senderId: session.identityId,
      recipientId: this.viewerId,
      sessionId: session.sessionId,
      sequence: client.nextSequence(),
      timestamp: Math.round(position.timestamp - this.#offset),
      retainUntil: retainUntil === null ? null : Math.round(retainUntil - this.#offset),
      ciphertext: encodeDevPayload({
        levelId: position.levelId,
        point: position.point,
        accuracyMeters: position.accuracyMeters,
      }),
      // No location key: the development payload is not encrypted to anyone.
      keyId: NO_KEY,
    };
    if (client.send({ type: 'location', envelopes: [envelope] })) this.#stats.sent++;
  }

  // ------------------------------------------------------------ this device

  #count(message: ServerMessage) {
    if (message.type !== 'rejected') return;
    const rejected = this.#stats.rejected;
    rejected[message.code] = (rejected[message.code] ?? 0) + 1;
  }

  #viewerMessage(message: ServerMessage) {
    const emit = this.#options.onEvent;
    switch (message.type) {
      case 'welcome':
      // Synthetic identities upload no location keys.
      case 'locationKey':
        return;
      case 'rejected':
        return this.#count(message);
      case 'presence': {
        const friendId = this.#byIdentity.get(message.identityId);
        if (!friendId) return void this.#stats.ignored++;
        return emit({ kind: 'presence', friendId, connected: message.online });
      }
      case 'sharingStopped': {
        const friendId = this.#byIdentity.get(message.identityId);
        if (!friendId) return void this.#stats.ignored++;
        return emit({ kind: 'stopped', friendId });
      }
      case 'location': {
        const envelope = message.envelope;
        const friendId = this.#byIdentity.get(envelope.senderId);
        const payload = decodeDevPayload(envelope.ciphertext);
        if (!friendId || envelope.recipientId !== this.viewerId || !payload) {
          return void this.#stats.ignored++;
        }
        this.#stats.delivered++;
        if (message.held) this.#stats.held++;
        return emit({
          kind: 'position',
          friendId,
          position: {
            ...payload,
            timestamp: envelope.timestamp + this.#offset,
            source: 'simulated',
          },
          retainUntil: envelope.retainUntil === null ? null : envelope.retainUntil + this.#offset,
          ...(message.held ? { held: true } : {}),
        });
      }
    }
  }
}
