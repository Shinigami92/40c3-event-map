import { base64url, fingerprint, generateIdentity, publicIdentity } from '@event-map/crypto';
import {
  AuthClient,
  FriendsClient,
  InvitationFlow,
  MemoryPinStore,
  parseLink,
  type ScannedLink,
} from '@event-map/identity';
import {
  PROTOCOL_VERSION,
  RelayClient,
  type EncryptedLocationEnvelope,
  type ServerMessage,
  type WebSocketLike,
} from '@event-map/protocol';

/*
 * Synthetic clients for the production smoke test and the load test (SPEC.md §8.7). They
 * use the app's own client code for signing in, invitations and the relay, from Node
 * instead of a browser: a cookie jar stands in for the browser's, and the Origin header is
 * set by hand. Their identities are synthetic and are deleted when a run ends.
 */

/** A `fetch` with its own cookie jar and Origin, like one browser profile. */
export function browserFetch(origin: string): typeof fetch & { cookies(): string } {
  const jar = new Map<string, string>();
  const cookies = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  const fetchImpl = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', origin);
    if (jar.size) headers.set('cookie', cookies());
    const response = await fetch(input, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const at = pair!.indexOf('=');
      const [name, value] = [pair!.slice(0, at), pair!.slice(at + 1)];
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return response;
  };
  return Object.assign(fetchImpl, { cookies });
}

/** A WebSocket with Origin and cookies, as a browser on `origin` would open it. */
export function nodeSocket(url: string, origin: string, cookie?: string): WebSocketLike {
  const headers: Record<string, string> = { origin };
  if (cookie) headers['cookie'] = cookie;
  // Node's WebSocket (undici) takes headers; the browser's does not need them.
  return new WebSocket(url, { headers } as never) as unknown as WebSocketLike;
}

/** Collects server messages and waits for the ones a check expects. */
export class Inbox {
  readonly messages: ServerMessage[] = [];
  #waiters = new Set<() => void>();

  push(message: ServerMessage): void {
    this.messages.push(message);
    for (const wake of this.#waiters) wake();
  }

  /** The first message (from `from` on) that matches, or null after `timeoutMs`. */
  async waitFor<T extends ServerMessage>(
    match: (message: ServerMessage) => message is T,
    timeoutMs: number,
    from?: number,
  ): Promise<T | null>;
  async waitFor(
    match: (message: ServerMessage) => boolean,
    timeoutMs: number,
    from?: number,
  ): Promise<ServerMessage | null>;
  async waitFor(
    match: (message: ServerMessage) => boolean,
    timeoutMs: number,
    from = 0,
  ): Promise<ServerMessage | null> {
    const find = () => this.messages.slice(from).find(match) ?? null;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = find();
      if (found || Date.now() >= deadline) return found;
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.#waiters.delete(wake);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(wake, deadline - Date.now());
        this.#waiters.add(wake);
      });
    }
  }
}

export interface SyntheticOptions {
  /** The API base, for example `https://map.example.org/api`. */
  apiUrl: string;
  /** The app's origin, which the server allows and signatures are bound to. */
  origin: string;
}

/** A registered synthetic identity with its own cookie jar. */
export class SyntheticPerson {
  readonly id: string;
  readonly auth: AuthClient;
  readonly friends: FriendsClient;
  readonly inbox = new Inbox();
  #options: SyntheticOptions;
  #fetch: ReturnType<typeof browserFetch>;
  #flow: InvitationFlow;
  #relay: RelayClient | null = null;

  private constructor(
    options: SyntheticOptions,
    fetchImpl: ReturnType<typeof browserFetch>,
    auth: AuthClient,
    id: string,
    flow: InvitationFlow,
  ) {
    this.#options = options;
    this.#fetch = fetchImpl;
    this.auth = auth;
    this.id = id;
    this.#flow = flow;
    this.friends = new FriendsClient({ baseUrl: options.apiUrl, fetch: fetchImpl });
  }

  /** Creates keys and registers them (the server's registration limits apply). */
  static async register(options: SyntheticOptions): Promise<SyntheticPerson> {
    const fetchImpl = browserFetch(options.origin);
    const auth = new AuthClient({
      baseUrl: options.apiUrl,
      origin: options.origin,
      fetch: fetchImpl,
    });
    const keys = await generateIdentity();
    const result = await auth.register(keys);
    if (result !== 'ok') throw new Error(`registration: ${result}`);
    const identity = await publicIdentity(keys);
    const flow = new InvitationFlow({
      client: new FriendsClient({ baseUrl: options.apiUrl, fetch: fetchImpl }),
      pins: new MemoryPinStore(),
      me: { identity, fingerprint: await fingerprint(identity) },
      origin: options.origin,
    });
    return new SyntheticPerson(options, fetchImpl, auth, keys.identityId, flow);
  }

  /**
   * Becomes a verified friend of `other` the way two people do in person: this one shows
   * the QR code, the other scans it and shows the response code, which this one scans.
   */
  async befriend(other: SyntheticPerson): Promise<void> {
    const shown = await this.#flow.invite();
    if (shown.step !== 'inviting') throw new Error(`invite: ${JSON.stringify(shown)}`);
    const link = parseLink(shown.qrText) as ScannedLink & { kind: 'invite' };
    const joined = await other.#flow.redeem(link, true);
    if (joined.step !== 'joined' || !joined.responseText) {
      throw new Error(`redeem: ${JSON.stringify(joined)}`);
    }
    await other.#flow.confirm('synthetic');
    const scanned = await this.#flow.scanResponse(parseLink(joined.responseText)!);
    if (scanned.step !== 'joined' || !scanned.verified) {
      throw new Error(`response: ${JSON.stringify(scanned)}`);
    }
    const done = await this.#flow.confirm('synthetic');
    if (done.step !== 'done') throw new Error(`confirm: ${JSON.stringify(done)}`);
  }

  /** Opens the WebSocket session (with reconnects, as the app does). */
  connect(): RelayClient {
    const ws = this.#options.apiUrl.replace(/^http/, 'ws');
    this.#relay ??= new RelayClient({
      url: async () => `${ws}/ws`,
      createSocket: (url) => nodeSocket(url, this.#options.origin, this.#fetch.cookies()),
      onMessage: (message) => this.inbox.push(message),
    });
    this.#relay.start();
    return this.#relay;
  }

  get relay(): RelayClient | null {
    return this.#relay;
  }

  /**
   * An envelope for `recipient` with random bytes as ciphertext: the relay never reads
   * it, and these are no positions at all.
   */
  envelope(recipient: string, retainMs: number | null): EncryptedLocationEnvelope {
    const session = this.#relay?.session;
    if (!session) throw new Error('not connected');
    const now = Date.now();
    return {
      protocolVersion: PROTOCOL_VERSION,
      senderId: this.id,
      recipientId: recipient,
      sessionId: session.sessionId,
      sequence: this.#relay!.nextSequence(),
      timestamp: now,
      retainUntil: retainMs === null ? null : now + retainMs,
      ciphertext: base64url(crypto.getRandomValues(new Uint8Array(96))),
      signature: '',
    };
  }

  disconnect(): void {
    this.#relay?.stop();
  }

  /** Deletes the identity on the server, with its friendships. */
  async delete(): Promise<boolean> {
    this.disconnect();
    return (await this.auth.deleteIdentity()) === 'ok';
  }
}
