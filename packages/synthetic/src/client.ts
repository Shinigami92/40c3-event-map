import {
  createRevocation,
  fingerprint,
  generateIdentity,
  publicIdentity,
  type IdentityKeys,
  type VenueFrame,
} from '@event-map/crypto';
import {
  AuthClient,
  FriendLocationKeys,
  FriendsClient,
  InvitationFlow,
  LocationReceiver,
  LocationSender,
  MemoryLocationKeyStore,
  MemoryPinStore,
  MemoryReplayStore,
  OwnLocationKeys,
  ReplayGuard,
  RevocationWatch,
  openFriendProfile,
  parseLink,
  pinnedIdentity,
  reconcile,
  revokedPin,
  sealOwnProfile,
  type AuthResult,
  type LocationFix,
  type OpenedProfile,
  type OwnProfile,
  type PinnedFriend,
  type Received,
  type ScannedLink,
} from '@event-map/identity';
import {
  RelayClient,
  type EncryptedLocationEnvelope,
  type EncryptedProfile,
  type FriendPermissions,
  type ServerMessage,
  type WebSocketLike,
} from '@event-map/protocol';

/*
 * Synthetic clients for the production smoke test and the load test (SPEC.md §8.7). They
 * use the app's own client code for signing in, invitations, the relay and the end-to-end
 * encryption, from Node instead of a browser: a cookie jar stands in for the browser's,
 * and the Origin header is set by hand. Their identities are synthetic and are deleted
 * when a run ends.
 */

/** No place at all: the origin of the plan, marked approximate and outdated, at the worst
 * accuracy a payload can state. */
export const SYNTHETIC_FIX: LocationFix = {
  floorIndex: 0,
  xMm: 0,
  yMm: 0,
  accuracyCentimetres: 100_000,
  source: 0,
  approximate: true,
  outdated: true,
};
const SYNTHETIC_FRAME: VenueFrame = { floors: 1, minXMm: 0, minYMm: 0, maxXMm: 0, maxYMm: 0 };
/** Shares everything: what the server enforces is tested apart from what the device does. */
const OPEN: FriendPermissions = {
  shareMyLocation: true,
  allowViewingTheirLocation: true,
  shareOnlyWhileActive: false,
  locationPrecision: 'precise',
};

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
  readonly #keys: IdentityKeys;
  readonly #pins: MemoryPinStore;
  /** One app session: announced to the server and named in every envelope. */
  readonly #sessionId = crypto.randomUUID();
  readonly #own: OwnLocationKeys;
  readonly #friendKeys = new FriendLocationKeys();
  readonly #replayStore = new MemoryReplayStore();
  readonly #sender: LocationSender;
  #receiver: LocationReceiver;
  #pinned = new Map<string, PinnedFriend>();
  #revoked = false;

  private constructor(
    options: SyntheticOptions,
    fetchImpl: ReturnType<typeof browserFetch>,
    auth: AuthClient,
    keys: IdentityKeys,
    flow: InvitationFlow,
    pins: MemoryPinStore,
  ) {
    this.#options = options;
    this.#fetch = fetchImpl;
    this.auth = auth;
    this.id = keys.identityId;
    this.#keys = keys;
    this.#flow = flow;
    this.#pins = pins;
    this.friends = new FriendsClient({ baseUrl: options.apiUrl, fetch: fetchImpl });
    this.#own = new OwnLocationKeys(new MemoryLocationKeyStore(), keys);
    this.#sender = new LocationSender({
      identity: keys,
      sessionId: this.#sessionId,
      keys: this.#friendKeys,
    });
    this.#receiver = this.#newReceiver();
  }

  #newReceiver(): LocationReceiver {
    return new LocationReceiver({
      identity: this.#keys,
      keys: this.#own,
      replay: new ReplayGuard(this.#replayStore),
      frame: SYNTHETIC_FRAME,
      friend: (id) => {
        const pin = this.#pinned.get(id);
        return pin ? { pin, permissions: OPEN } : null;
      },
    });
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
    const pins = new MemoryPinStore();
    const flow = new InvitationFlow({
      client: new FriendsClient({ baseUrl: options.apiUrl, fetch: fetchImpl }),
      pins,
      me: { identity, fingerprint: await fingerprint(identity) },
      origin: options.origin,
    });
    return new SyntheticPerson(options, fetchImpl, auth, keys, flow, pins);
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
      sessionId: this.#sessionId,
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

  /** Makes this identity's current location key and uploads its certificate. */
  async uploadLocationKey(): Promise<void> {
    const result = await this.friends.uploadLocationKey(await this.#own.current(Date.now()));
    if (!result.ok) throw new Error(`location key: ${result.error}`);
  }

  /**
   * Loads the friends and checks the location keys the server hands out against the keys
   * pinned at the invitation. Returns the friends this identity can encrypt to.
   */
  async loadFriendKeys(): Promise<string[]> {
    const list = await this.friends.friends();
    if (!list.ok) throw new Error(`friend list: ${list.error}`);
    this.#pinned = new Map((await this.#pins.all()).map((pin) => [pin.identityId, pin]));
    const now = Date.now();
    const usable: string[] = [];
    for (const info of list.value) {
      const pin = this.#pinned.get(info.identity.identityId);
      if (!pin?.verified) continue;
      const friend = pinnedIdentity(pin);
      for (const certificate of info.locationKeys) {
        await this.#friendKeys.offer(friend, certificate, now);
      }
      if (this.#friendKeys.current(friend, now)) usable.push(friend.identityId);
    }
    return usable;
  }

  /**
   * An envelope for a verified friend, sealed as the app seals a position: `SYNTHETIC_FIX`,
   * which is no place at all.
   */
  async seal(recipient: string, retainMs: number | null): Promise<EncryptedLocationEnvelope> {
    const pin = this.#pinned.get(recipient);
    if (!pin) throw new Error('not a pinned friend: call loadFriendKeys first');
    const now = Date.now();
    const sealed = await this.#sender.seal(
      {
        friends: [{ pin, permissions: OPEN }],
        precise: SYNTHETIC_FIX,
        approximate: SYNTHETIC_FIX,
        retainUntil: retainMs === null ? null : now + retainMs,
      },
      now,
    );
    const [envelope] = sealed.envelopes;
    if (!envelope) throw new Error('no valid location key for the friend');
    return envelope;
  }

  /** A profile for a verified friend, sealed as the app seals the user's own. */
  async sealProfile(recipient: string, profile: OwnProfile): Promise<EncryptedProfile> {
    const pin = this.#pinned.get(recipient);
    if (!pin) throw new Error('not a pinned friend: call loadFriendKeys first');
    const friend = pinnedIdentity(pin);
    const key = this.#friendKeys.current(friend, Date.now());
    if (!key) throw new Error('no valid location key for the friend');
    return sealOwnProfile({ identity: this.#keys, friend, key, profile });
  }

  /** Opens what the server handed out as a friend's profile, with every check the app
   * makes. */
  async openProfile(sender: string, encrypted: unknown): Promise<OpenedProfile> {
    const pin = this.#pinned.get(sender);
    if (!pin) return { ok: false, problem: 'unknown-sender' };
    return openFriendProfile({
      identity: this.#keys,
      pin,
      keys: this.#own,
      encrypted,
      now: Date.now(),
    });
  }

  /** Opens an envelope with every check the app makes. */
  open(envelope: EncryptedLocationEnvelope): Promise<Received> {
    return this.#receiver.receive(envelope, Date.now());
  }

  /**
   * As if the app was closed and opened again: what was accepted is remembered, positions
   * are not.
   */
  async restart(): Promise<void> {
    await this.#receiver.flush();
    this.#receiver = this.#newReceiver();
  }

  disconnect(): void {
    this.#relay?.stop();
  }

  /**
   * Revokes this identity for good with its own revocation certificate, as its owner would
   * from another device. The server keeps one small record of it (a hash and a signature)
   * until all data is deleted.
   */
  async revoke(): Promise<boolean> {
    this.disconnect();
    this.#revoked = (await this.auth.revoke(await createRevocation(this.#keys))) === 'ok';
    return this.#revoked;
  }

  /** Tries to register the same identity again. */
  registerAgain(): Promise<AuthResult> {
    return this.auth.register(this.#keys);
  }

  /**
   * Asks the server about the pinned friends it no longer lists, and checks its answer as
   * the app does: against the keys pinned at the invitation. Returns the friends proven
   * revoked.
   */
  async revokedFriends(): Promise<string[]> {
    const list = await this.friends.friends();
    if (!list.ok) throw new Error(`friend list: ${list.error}`);
    const watch = new RevocationWatch({
      ask: (ids) => this.friends.revocations(ids),
      mark: (pin) => this.#pins.save(revokedPin(pin)),
    });
    // Later than any pin was made, so none counts as still pending.
    const later = Date.now() + 60 * 60 * 1000;
    return watch.check(reconcile(list.value, await this.#pins.all(), later));
  }

  /** Deletes the identity on the server, with its friendships. A revoked one is gone. */
  async delete(): Promise<boolean> {
    this.disconnect();
    return this.#revoked || (await this.auth.deleteIdentity()) === 'ok';
  }
}
