import type { ClientMessage } from './generated/ClientMessage.ts';
import type { ServerMessage } from './generated/ServerMessage.ts';
import { parseServerMessage } from './parse.ts';

/** This device's connection to the server. */
export type RelayState = 'connected' | 'connecting' | 'offline';

/**
 * An event handler property. Method syntax makes the parameter bivariant, so the DOM's
 * `WebSocket` (whose handlers take `MessageEvent`, `CloseEvent`, ...) fits.
 */
type Handler<E> = { handle(event: E): void }['handle'] | null;

/** The part of the browser `WebSocket` the client uses (Node has the same global). */
export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  onopen: Handler<unknown>;
  onmessage: Handler<{ data: unknown }>;
  onclose: Handler<unknown>;
  onerror: Handler<unknown>;
}

export interface RelayClientOptions {
  /**
   * The URL for the next connection attempt. It may sign in first; a rejected promise
   * counts as a failed attempt.
   */
  url: () => Promise<string>;
  createSocket: (url: string) => WebSocketLike;
  onMessage: (message: ServerMessage) => void;
  onState?: (state: RelayState) => void;
  /** Called with a short reason when an attempt fails or a connection drops. */
  onProblem?: (reason: string) => void;
  /** For backoff jitter (tests pass a seeded one). */
  random?: () => number;
  /** The app session's ID; a random UUID by default (tests pass a fixed one). */
  sessionId?: string;
}

export interface RelaySession {
  identityId: string;
  sessionId: string;
}

/** SPEC.md §13: reconnect with exponential backoff, with jitter, at most every 30 s. */
export function reconnectDelayMs(attempt: number, random: () => number): number {
  return Math.min(30_000, 1_000 * 2 ** attempt) * (0.5 + 0.5 * random());
}

/**
 * One WebSocket session with the relay, re-established with backoff after failures.
 * Messages are not queued while disconnected: positions are live data, and the server
 * holds the last known one where the sender allows it.
 *
 * One client is one app session (docs/CRYPTOGRAPHY.md, "Replay protection"): it draws the
 * session ID itself, announces it in `hello` on every connection, and keeps it and the
 * sequence numbers across reconnects, so recipients see one session that goes on.
 */
export class RelayClient {
  #options: RelayClientOptions;
  #socket: WebSocketLike | null = null;
  #state: RelayState = 'offline';
  #session: RelaySession | null = null;
  #running = false;
  #attempt = 0;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  #sequence = 0;
  readonly #sessionId: string;
  /** Distinguishes the current connection from older ones whose callbacks still fire. */
  #generation = 0;

  constructor(options: RelayClientOptions) {
    this.#options = options;
    this.#sessionId = options.sessionId ?? crypto.randomUUID();
  }

  get state(): RelayState {
    return this.#state;
  }

  /** The current session, after the server's welcome. */
  get session(): RelaySession | null {
    return this.#session;
  }

  /** Starts connecting (the device has network). */
  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#attempt = 0;
    this.#setState('connecting');
    void this.#connect();
  }

  /** Closes the connection and stays offline until `start`. */
  stop(): void {
    this.#running = false;
    this.#teardown();
    this.#setState('offline');
  }

  /** Sends a message if connected. Returns false otherwise. */
  send(message: ClientMessage): boolean {
    if (this.#state !== 'connected' || !this.#socket) return false;
    this.#socket.send(JSON.stringify(message));
    return true;
  }

  /** The next sequence number for this app session's envelopes (SPEC.md §12). */
  nextSequence(): number {
    return ++this.#sequence;
  }

  async #connect(): Promise<void> {
    const generation = ++this.#generation;
    let url: string;
    try {
      url = await this.#options.url();
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#options.onProblem?.(`sign-in failed: ${String(error)}`);
      this.#retry();
      return;
    }
    if (generation !== this.#generation || !this.#running) return;
    const socket = this.#options.createSocket(url);
    this.#socket = socket;
    socket.onopen = () => {
      if (generation !== this.#generation) return;
      const hello: ClientMessage = { type: 'hello', sessionId: this.#sessionId };
      socket.send(JSON.stringify(hello));
    };
    socket.onmessage = (event) => {
      if (generation !== this.#generation || typeof event.data !== 'string') return;
      const message = parseServerMessage(event.data);
      if (!message) return; // SPEC.md §4: ignore anything malformed
      if (message.type === 'welcome') this.#welcome(message);
      this.#options.onMessage(message);
    };
    socket.onclose = () => {
      if (generation !== this.#generation) return;
      this.#options.onProblem?.(this.#session ? 'connection lost' : 'connection refused');
      this.#teardown();
      this.#retry();
    };
    socket.onerror = () => {
      // A close event always follows.
    };
  }

  #welcome(message: Extract<ServerMessage, { type: 'welcome' }>) {
    this.#session = { identityId: message.identityId, sessionId: this.#sessionId };
    this.#attempt = 0;
    this.#heartbeatTimer = setInterval(
      () => this.send({ type: 'heartbeat' }),
      message.heartbeatIntervalMs,
    );
    this.#setState('connected');
  }

  #retry() {
    if (!this.#running) return;
    this.#setState('connecting');
    const delay = reconnectDelayMs(this.#attempt++, this.#options.random ?? Math.random);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#connect();
    }, delay);
  }

  #teardown() {
    this.#generation++;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    if (this.#heartbeatTimer) clearInterval(this.#heartbeatTimer);
    this.#retryTimer = null;
    this.#heartbeatTimer = null;
    this.#session = null;
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }
  }

  #setState(state: RelayState) {
    if (state === this.#state) return;
    this.#state = state;
    this.#options.onState?.(state);
  }
}
