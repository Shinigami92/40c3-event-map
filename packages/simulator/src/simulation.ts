import {
  MAX_MESSAGE_AGE_MS,
  createApproximator,
  type Approximator,
  type FeedConnectionState,
  type FriendEvent,
  type FriendProfile,
  type Position,
} from '@event-map/positioning';
import { findRoute } from '@event-map/routing';
import { backoffMs, Link, NETWORK_PRESETS, type NetworkConditions } from './network.ts';
import { createRandom, type Random } from './random.ts';
import { RouteWalker } from './walker.ts';
import type { SimWorld, Target } from './world.ts';

/*
 * Simulated attendees for development (SPEC.md §8).
 *
 * Messages take the path they will take in the real system: from an attendee's device
 * over its connection to a simulated server, which checks them, holds last known
 * positions and tracks presence, and from there over this device's connection to the app.
 * By default the network and the server are models of SPEC.md §8.4 and §11–13. With the
 * `external` transport, the same attendees drive real clients instead (§8.3): devices hand
 * their messages to `onOutgoing`, report network changes through `onDeviceNetwork`, and
 * the clients report sessions back with `setExternalConnected`.
 */

/** Internal step; simulations are deterministic for a seed regardless of frame timing. */
export const TICK_MS = 100;
/** SPEC.md §13: the server notices a lost connection after this long. */
export const PRESENCE_TTL_MS = 15_000;
export const DEFAULT_RETENTION_MS = 60 * 60_000;

export interface PositioningSettings {
  /** How often the device produces a position. */
  updateIntervalMs: number;
  /** Standard deviation of random error per reading, in metres. */
  noiseMeters: number;
  /** The accuracy radius the device reports (it can be too optimistic). */
  accuracyMeters: number;
  /** Slow systematic error, growing in a wandering direction. */
  driftMetersPerMinute: number;
  /** Probability that a reading is missing. */
  missingProbability: number;
  /** Delay between measuring and sending (sensor processing). */
  delayMs: number;
}

export const DEFAULT_POSITIONING: PositioningSettings = {
  updateIntervalMs: 1_000,
  noiseMeters: 0.8,
  accuracyMeters: 3,
  driftMetersPerMinute: 0,
  missingProbability: 0,
  delayMs: 100,
};

export type Behavior =
  | { kind: 'stationary' }
  | { kind: 'wander'; pauseSeconds: [number, number] }
  | { kind: 'waypoints'; targets: Target[]; loop: boolean; pauseSeconds: [number, number] };

export interface AttendeeSpec {
  id: string;
  name: string;
  color: number;
  start: Target;
  /** Walking speed in m/s. */
  speed: number;
  behavior: Behavior;
  startDelaySeconds?: number;
  positioning?: Partial<PositioningSettings>;
  /** Whether the device has network. Default true. */
  online?: boolean;
  network?: Partial<NetworkConditions>;
  sharing?: boolean;
  /** How long friends keep the last known position; null = off. Default 1 hour. */
  retentionMs?: number | null;
  permissions?: Partial<SimPermissions>;
  /**
   * How the attendee changes floors: `stepFree` avoids stairs and steps, `elevators` allows
   * lifts (both as in the app's route options). Default: stairs only.
   */
  route?: { stepFree?: boolean; elevators?: boolean };
  /** The friendship with this device (SPEC.md §10). Default: verified. */
  friendship?: Friendship;
}

/**
 * - `none`: not friends yet (an invitation is still to come); not in the friend list.
 * - `unverified`: friends by link or typed code; nothing is exchanged until both sides
 *   compared the safety number.
 * - `verified`: both sides compared it (or scanned each other's QR code).
 */
export type Friendship = 'none' | 'unverified' | 'verified';

/**
 * The two directions between an attendee and this device (SPEC.md §11). The attendee sets
 * `sharesWithMe`, `precision` and `onlyWhileActive`; this device sets `viewing`.
 */
export interface SimPermissions {
  sharesWithMe: boolean;
  /** Approximate positions are reduced on the attendee's device, before sending. */
  precision: 'precise' | 'approximate';
  /** No last known position for this device. */
  onlyWhileActive: boolean;
  /** This device wants to see the attendee. */
  viewing: boolean;
}

export const DEFAULT_PERMISSIONS: SimPermissions = {
  sharesWithMe: true,
  precision: 'precise',
  onlyWhileActive: false,
  viewing: true,
};

export type TimelineAction =
  /** The attendee's device loses or regains network. */
  | { kind: 'offline' }
  | { kind: 'online' }
  | { kind: 'start-sharing' }
  | { kind: 'stop-sharing' }
  | { kind: 'permissions'; permissions: Partial<SimPermissions> }
  /** The attendee and this device become friends: by QR code (verified) or by link. */
  | { kind: 'befriend'; verified: boolean }
  /** Both sides compared the safety number. */
  | { kind: 'verify' }
  | { kind: 'sensor-loss'; seconds: number }
  | { kind: 'positioning'; settings: Partial<PositioningSettings> }
  /** A sudden correction: the accumulated drift disappears at once. */
  | { kind: 'reset-drift' }
  | { kind: 'network'; conditions: Partial<NetworkConditions> };

export type GlobalAction =
  | { kind: 'server-down' }
  | { kind: 'server-up' }
  /** This device (the one running the app) loses or regains network. */
  | { kind: 'viewer-offline' }
  | { kind: 'viewer-online' }
  | { kind: 'viewer-network'; conditions: Partial<NetworkConditions> };

export type TimelineEntry =
  | { atSeconds: number; attendeeId: string; action: TimelineAction }
  | { atSeconds: number; attendeeId?: undefined; action: GlobalAction };

/** This device's connection to the server, as the app sees it. */
export type ConnectionState = FeedConnectionState;

export interface AttendeeSnapshot {
  id: string;
  name: string;
  color: number;
  speed: number;
  behavior: Behavior['kind'];
  /** Where the attendee really is (only the simulator knows this). */
  truth: Target;
  walking: boolean;
  /** The last position the device produced. */
  reported: Position | null;
  /** Distance between the last reported and the true position, in metres. */
  errorMeters: number | null;
  driftMeters: number;
  /** The device has network. */
  online: boolean;
  /** The device has a session with the server. */
  connected: boolean;
  network: NetworkConditions;
  sharing: boolean;
  retentionMs: number | null;
  permissions: SimPermissions;
  friendship: Friendship;
  sensorLost: boolean;
  positioning: PositioningSettings;
}

export interface NetworkStats {
  /** Messages sent by attendees' devices. */
  sent: number;
  /** Messages that reached this device. */
  delivered: number;
  /** In flight when a connection dropped or the server went down. */
  lost: number;
  /** Rejected by the server: older than the maximum message age. */
  rejectedStale: number;
  /** Rejected by the server: not newer than the last one (duplicates, late arrivals). */
  rejectedOutdated: number;
  /** Extra copies created by resends. */
  duplicated: number;
  /** Longest time from measuring to arrival at this device for live positions, in ms. */
  maxDelayMs: number;
}

export interface NetworkSnapshot {
  serverAvailable: boolean;
  viewer: {
    online: boolean;
    state: ConnectionState;
    attempt: number;
    nextAttemptInMs: number | null;
    conditions: NetworkConditions;
  };
  stats: NetworkStats;
}

/** A device's connection to the server. */
interface Client {
  online: boolean;
  connected: boolean;
  attempt: number;
  /** Elapsed ms of the next connection attempt, or null if none is planned. */
  nextAttemptAt: number | null;
  uplink: Link;
  downlink: Link;
  random: Random;
}

interface Attendee {
  spec: AttendeeSpec;
  random: Random;
  client: Client;
  truth: Target;
  behavior: Behavior;
  speed: number;
  walker: RouteWalker | null;
  walkedSeconds: number;
  pausedUntil: number;
  waypointIndex: number;
  positioning: PositioningSettings;
  drift: [number, number];
  driftHeading: number;
  nextReadingAt: number;
  sensorLostUntil: number;
  reported: Position | null;
  sharing: boolean;
  retentionMs: number | null;
  permissions: SimPermissions;
  friendship: Friendship;
}

/** What the server knows about a sender. Memory only: lost when the server restarts. */
interface ServerSender {
  connected: boolean;
  /** Presence as announced to friends. */
  present: boolean;
  /** When a lost connection is declared gone (elapsed ms). */
  goneAt: number | null;
  /** Timestamp of the newest accepted message (sequence check). */
  lastTimestamp: number;
  /** The held last known position (SPEC.md §11). */
  held: Extract<FriendEvent, { kind: 'position' }> | null;
  /** The global switch as the server knows it. Off hides presence too. */
  sharing: boolean;
}

type Hop = 'send' | 'to-server' | 'to-viewer';

interface InFlight {
  at: number;
  order: number;
  hop: Hop;
  attendeeId: string;
  event: FriendEvent;
}

/** A message from an attendee's device to the server. */
export type OutgoingEvent = Extract<FriendEvent, { kind: 'position' | 'stopped' }>;

/**
 * - `model`: simulated connections and a model of the server (deterministic).
 * - `external`: real clients carry the messages (`onOutgoing`, `setExternalConnected`).
 */
export type Transport = 'model' | 'external';

export interface SimulationOptions {
  world: SimWorld;
  seed: number;
  /** Simulated wall-clock time at the start (ms since epoch). */
  startTime: number;
  attendees: AttendeeSpec[];
  timeline?: TimelineEntry[];
  /** Network of this device (the one running the app). Default: good. */
  viewerNetwork?: Partial<NetworkConditions>;
  transport?: Transport;
}

const emptyStats = (): NetworkStats => ({
  sent: 0,
  delivered: 0,
  lost: 0,
  rejectedStale: 0,
  rejectedOutdated: 0,
  duplicated: 0,
  maxDelayMs: 0,
});

export class Simulation {
  readonly world: SimWorld;
  readonly seed: number;
  readonly startTime: number;
  readonly transport: Transport;
  #elapsedMs = 0;
  #carryMs = 0;
  #random: Random;
  #attendees = new Map<string, Attendee>();
  #viewer: Client;
  #serverAvailable = true;
  #server = new Map<string, ServerSender>();
  #timeline: TimelineEntry[];
  #timelineIndex = 0;
  #inFlight: InFlight[] = [];
  #order = 0;
  #stats = emptyStats();
  #listeners = new Set<(event: FriendEvent) => void>();
  #rosterListeners = new Set<() => void>();
  #connectionListeners = new Set<(state: ConnectionState) => void>();
  #lastConnectionState: ConnectionState | null = null;
  #outgoingListeners = new Set<(attendeeId: string, event: OutgoingEvent) => void>();
  #deviceNetworkListeners = new Set<(attendeeId: string | null, online: boolean) => void>();
  #approximator: Approximator | null = null;

  constructor(options: SimulationOptions) {
    this.world = options.world;
    this.seed = options.seed;
    this.startTime = options.startTime;
    this.transport = options.transport ?? 'model';
    this.#random = createRandom(options.seed);
    this.#viewer = this.#createClient(this.#random.fork('viewer'), {
      ...NETWORK_PRESETS.good,
      ...options.viewerNetwork,
    });
    if (this.transport === 'model') this.#viewer.nextAttemptAt = 0;
    this.#timeline = [...(options.timeline ?? [])].sort((a, b) => a.atSeconds - b.atSeconds);
    for (const spec of options.attendees) this.add(spec);
  }

  /** Simulated time (ms since epoch). */
  get now(): number {
    return this.startTime + this.#elapsedMs;
  }

  get elapsedSeconds(): number {
    return this.#elapsedMs / 1000;
  }

  /** Synthetic identities for the friend list: those who are friends already. */
  profiles(): FriendProfile[] {
    return [...this.#attendees.values()]
      .filter((a) => a.friendship !== 'none')
      .map(({ spec, permissions, friendship }) => ({
        id: spec.id,
        name: spec.name,
        color: spec.color,
        simulated: true,
        hiddenByMe: !permissions.viewing,
        ...(friendship === 'unverified' && { unverified: true }),
      }));
  }

  /** Friend events as they arrive at this device. */
  onEvent(listener: (event: FriendEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called when attendees are added or removed. */
  onRosterChange(listener: () => void): () => void {
    this.#rosterListeners.add(listener);
    return () => this.#rosterListeners.delete(listener);
  }

  /** Called when this device's connection state changes. */
  onConnectionChange(listener: (state: ConnectionState) => void): () => void {
    this.#connectionListeners.add(listener);
    return () => this.#connectionListeners.delete(listener);
  }

  /** External transport: messages attendees' devices send while they have a session. */
  onOutgoing(listener: (attendeeId: string, event: OutgoingEvent) => void): () => void {
    this.#outgoingListeners.add(listener);
    return () => this.#outgoingListeners.delete(listener);
  }

  /**
   * External transport: a device lost or regained network (`null` is this device), so
   * its client must disconnect or reconnect.
   */
  onDeviceNetwork(listener: (attendeeId: string | null, online: boolean) => void): () => void {
    this.#deviceNetworkListeners.add(listener);
    return () => this.#deviceNetworkListeners.delete(listener);
  }

  /** External transport: a client gained or lost its session (`null` is this device). */
  setExternalConnected(attendeeId: string | null, connected: boolean): void {
    if (this.transport !== 'external') return;
    if (attendeeId === null) {
      this.#viewer.connected = connected;
      this.#emitConnection();
      return;
    }
    const a = this.#attendees.get(attendeeId);
    if (!a || a.client.connected === connected) return;
    a.client.connected = connected;
    // A stop that could not be sent while offline is sent now.
    if (connected && !a.sharing) this.#sendUp(a, { kind: 'stopped', friendId: a.spec.id });
  }

  get connectionState(): ConnectionState {
    const v = this.#viewer;
    return v.connected ? 'connected' : v.online ? 'connecting' : 'offline';
  }

  /** Advances simulated time in fixed ticks; leftovers carry over to the next call. */
  advance(ms: number): void {
    this.#carryMs += ms;
    while (this.#carryMs >= TICK_MS) {
      this.#carryMs -= TICK_MS;
      this.#elapsedMs += TICK_MS;
      this.#tick();
    }
  }

  snapshot(): AttendeeSnapshot[] {
    return [...this.#attendees.values()].map((a) => ({
      id: a.spec.id,
      name: a.spec.name,
      color: a.spec.color,
      speed: a.speed,
      behavior: a.behavior.kind,
      truth: a.truth,
      walking: a.walker !== null,
      reported: a.reported,
      errorMeters:
        a.reported && a.reported.levelId === a.truth.levelId
          ? Math.hypot(
              a.reported.point[0] - a.truth.point[0],
              a.reported.point[1] - a.truth.point[1],
            )
          : null,
      driftMeters: Math.hypot(a.drift[0], a.drift[1]),
      online: a.client.online,
      connected: a.client.connected,
      network: { ...a.client.uplink.conditions },
      sharing: a.sharing,
      retentionMs: a.retentionMs,
      permissions: { ...a.permissions },
      friendship: a.friendship,
      sensorLost: a.sensorLostUntil > this.#elapsedMs,
      positioning: { ...a.positioning },
    }));
  }

  network(): NetworkSnapshot {
    const v = this.#viewer;
    return {
      serverAvailable: this.#serverAvailable,
      viewer: {
        online: v.online,
        state: this.connectionState,
        attempt: v.attempt,
        nextAttemptInMs: v.nextAttemptAt === null ? null : v.nextAttemptAt - this.#elapsedMs,
        conditions: { ...v.downlink.conditions },
      },
      stats: { ...this.#stats },
    };
  }

  // ---------------------------------------------------------------- controls (dev panel)

  add(spec: AttendeeSpec): void {
    if (this.#attendees.has(spec.id)) throw new Error(`duplicate attendee ${spec.id}`);
    const random = this.#random.fork(spec.id);
    const client = this.#createClient(random.fork('network'), {
      ...NETWORK_PRESETS.good,
      ...spec.network,
    });
    client.online = spec.online ?? true;
    // Devices connect shortly after the start, not all at the same instant.
    client.nextAttemptAt =
      client.online && this.transport === 'model' ? this.#elapsedMs + random.range(0, 500) : null;
    const attendee: Attendee = {
      spec,
      random,
      client,
      truth: this.world.snap(spec.start) ?? spec.start,
      behavior: spec.behavior,
      speed: spec.speed,
      walker: null,
      walkedSeconds: 0,
      pausedUntil: this.#elapsedMs + (spec.startDelaySeconds ?? 0) * 1000,
      waypointIndex: 0,
      positioning: { ...DEFAULT_POSITIONING, ...spec.positioning },
      drift: [0, 0],
      driftHeading: random.range(0, 2 * Math.PI),
      nextReadingAt: this.#elapsedMs + random.range(0, 1000),
      sensorLostUntil: 0,
      reported: null,
      sharing: spec.sharing ?? true,
      retentionMs: spec.retentionMs === undefined ? DEFAULT_RETENTION_MS : spec.retentionMs,
      permissions: { ...DEFAULT_PERMISSIONS, ...spec.permissions },
      friendship: spec.friendship ?? 'verified',
    };
    this.#attendees.set(spec.id, attendee);
    this.#emitRoster();
  }

  remove(id: string): void {
    if (!this.#attendees.delete(id)) return;
    this.#inFlight = this.#inFlight.filter((m) => m.attendeeId !== id);
    this.#server.delete(id);
    // Removing a friend forgets them (SPEC.md §10), which the roster change does.
    this.#emitRoster();
  }

  /** The attendee's device loses or regains network. */
  setOnline(id: string, online: boolean): void {
    const a = this.#attendees.get(id);
    if (a) this.#setClientOnline(a.client, online, () => this.#dropAttendeeSession(a));
  }

  setNetwork(id: string, conditions: Partial<NetworkConditions>): void {
    const a = this.#attendees.get(id);
    if (a) a.client.uplink.conditions = { ...a.client.uplink.conditions, ...conditions };
  }

  /** This device loses or regains network. */
  setViewerOnline(online: boolean): void {
    this.#setClientOnline(this.#viewer, online, () => this.#dropViewerSession());
  }

  setViewerNetwork(conditions: Partial<NetworkConditions>): void {
    const link = this.#viewer.downlink;
    link.conditions = { ...link.conditions, ...conditions };
  }

  /**
   * Takes the server down (a crash: all memory state is lost) or brings it back. Only for
   * the model; stop the real server process to test that.
   */
  setServerAvailable(available: boolean): void {
    if (this.transport !== 'model' || available === this.#serverAvailable) return;
    this.#serverAvailable = available;
    if (available) return; // Clients find out on their next connection attempt.
    this.#stats.lost += this.#inFlight.filter((m) => m.hop !== 'send').length;
    this.#inFlight = this.#inFlight.filter((m) => m.hop === 'send');
    // SPEC.md §13: a restart never restores presence or held positions.
    this.#server.clear();
    const clients = [this.#viewer, ...[...this.#attendees.values()].map((a) => a.client)];
    for (const client of clients) {
      if (!client.connected) continue;
      client.connected = false;
      client.attempt = 0;
      client.nextAttemptAt = this.#elapsedMs + backoffMs(0, client.random);
    }
    this.#emitConnection();
  }

  setSharing(id: string, sharing: boolean): void {
    const a = this.#attendees.get(id);
    if (!a || a.sharing === sharing) return;
    a.sharing = sharing;
    if (!sharing) {
      // Unsent positions are discarded; SPEC.md §11: stopping deletes the held position.
      this.#inFlight = this.#inFlight.filter((m) => !(m.hop === 'send' && m.attendeeId === id));
      this.#sendUp(a, { kind: 'stopped', friendId: id });
    }
  }

  /**
   * Changes take effect at once (SPEC.md §11): when this device may no longer see the
   * attendee, the server deletes the held position and tells this device to forget it.
   * With the external transport, only the parts the sender's device applies take effect.
   */
  setPermissions(id: string, change: Partial<SimPermissions>): void {
    const a = this.#attendees.get(id);
    if (!a) return;
    const before = this.#visible(a);
    const viewing = a.permissions.viewing;
    a.permissions = { ...a.permissions, ...change };
    if (a.permissions.viewing !== viewing) this.#emitRoster();
    const after = this.#visible(a);
    const sender = this.#server.get(id);
    if (sender && (a.permissions.onlyWhileActive || (before && !after))) sender.held = null;
    if (before && !after) {
      this.#forward({ kind: 'stopped', friendId: id }, true);
    } else if (!before && after && sender?.present) {
      this.#forward({ kind: 'presence', friendId: id, connected: true });
    }
  }

  /**
   * The friendship changes (SPEC.md §10). Only a verified friendship lets anything through,
   * so verifying shows the attendee at once, and a friendship that is not (yet) verified
   * shows nothing.
   */
  setFriendship(id: string, friendship: Friendship): void {
    const a = this.#attendees.get(id);
    if (!a || a.friendship === friendship) return;
    const before = this.#visible(a);
    a.friendship = friendship;
    this.#emitRoster();
    const after = this.#visible(a);
    const sender = this.#server.get(id);
    if (before && !after) {
      if (sender) sender.held = null;
      this.#forward({ kind: 'stopped', friendId: id }, true);
    } else if (!before && after && sender?.present) {
      this.#forward({ kind: 'presence', friendId: id, connected: true });
    }
  }

  setRetention(id: string, retentionMs: number | null): void {
    const a = this.#attendees.get(id);
    if (a) a.retentionMs = retentionMs;
  }

  setSpeed(id: string, speed: number): void {
    const a = this.#attendees.get(id);
    if (!a) return;
    a.speed = speed;
    a.walker = null; // re-plan at the new speed
  }

  setPositioning(id: string, settings: Partial<PositioningSettings>): void {
    const a = this.#attendees.get(id);
    if (a) a.positioning = { ...a.positioning, ...settings };
  }

  loseSensor(id: string, seconds: number): void {
    const a = this.#attendees.get(id);
    if (a) a.sensorLostUntil = this.#elapsedMs + seconds * 1000;
  }

  resetDrift(id: string): void {
    const a = this.#attendees.get(id);
    if (a) a.drift = [0, 0];
  }

  /** Puts an attendee somewhere and keeps them there. */
  moveTo(id: string, target: Target): void {
    const a = this.#attendees.get(id);
    if (!a) return;
    a.truth = this.world.snap(target) ?? target;
    a.walker = null;
    a.behavior = { kind: 'stationary' };
  }

  setBehavior(id: string, behavior: Behavior): void {
    const a = this.#attendees.get(id);
    if (!a) return;
    a.behavior = behavior;
    a.walker = null;
    a.waypointIndex = 0;
    a.pausedUntil = this.#elapsedMs;
  }

  // ---------------------------------------------------------------- tick

  #tick() {
    const t = this.#elapsedMs;
    while (this.#timelineIndex < this.#timeline.length) {
      const entry = this.#timeline[this.#timelineIndex]!;
      if (entry.atSeconds * 1000 > t) break;
      this.#timelineIndex++;
      this.#apply(entry);
    }
    if (this.transport === 'model') {
      this.#attemptConnections(t);
      this.#expirePresence(t);
    }
    for (const a of this.#attendees.values()) {
      this.#move(a, t);
      this.#measure(a, t);
    }
    this.#deliver(t);
  }

  #apply(entry: TimelineEntry) {
    if (entry.attendeeId === undefined) {
      const action = entry.action;
      switch (action.kind) {
        case 'server-down':
          return this.setServerAvailable(false);
        case 'server-up':
          return this.setServerAvailable(true);
        case 'viewer-offline':
          return this.setViewerOnline(false);
        case 'viewer-online':
          return this.setViewerOnline(true);
        case 'viewer-network':
          return this.setViewerNetwork(action.conditions);
      }
    }
    const id = entry.attendeeId;
    const action = entry.action;
    switch (action.kind) {
      case 'offline':
        return this.setOnline(id, false);
      case 'online':
        return this.setOnline(id, true);
      case 'start-sharing':
        return this.setSharing(id, true);
      case 'stop-sharing':
        return this.setSharing(id, false);
      case 'permissions':
        return this.setPermissions(id, action.permissions);
      case 'befriend':
        if (this.#attendees.get(id)?.friendship !== 'none') return;
        return this.setFriendship(id, action.verified ? 'verified' : 'unverified');
      case 'verify':
        if (this.#attendees.get(id)?.friendship !== 'unverified') return;
        return this.setFriendship(id, 'verified');
      case 'sensor-loss':
        return this.loseSensor(id, action.seconds);
      case 'positioning':
        return this.setPositioning(id, action.settings);
      case 'reset-drift':
        return this.resetDrift(id);
      case 'network':
        return this.setNetwork(id, action.conditions);
    }
  }

  // ---------------------------------------------------------------- connections

  #createClient(random: Random, conditions: NetworkConditions): Client {
    return {
      online: true,
      connected: false,
      attempt: 0,
      nextAttemptAt: null,
      // Both directions share the conditions of the device's network.
      uplink: new Link(random.fork('up'), conditions),
      downlink: new Link(random.fork('down'), conditions),
      random,
    };
  }

  #setClientOnline(client: Client, online: boolean, dropSession: () => void) {
    if (client.online === online) return;
    client.online = online;
    if (this.transport === 'external') {
      if (!online) client.connected = false;
      const attendee = [...this.#attendees.values()].find((a) => a.client === client);
      for (const listener of this.#deviceNetworkListeners) {
        listener(attendee ? attendee.spec.id : null, online);
      }
      this.#emitConnection();
      return;
    }
    if (online) {
      client.attempt = 0;
      client.nextAttemptAt = this.#elapsedMs + backoffMs(0, client.random);
    } else {
      client.nextAttemptAt = null;
      if (client.connected) dropSession();
    }
    this.#emitConnection();
  }

  #attemptConnections(t: number) {
    const tryConnect = (client: Client, onConnected: () => void) => {
      if (client.nextAttemptAt === null || t < client.nextAttemptAt) return;
      if (client.online && this.#serverAvailable) {
        client.connected = true;
        client.attempt = 0;
        client.nextAttemptAt = null;
        client.uplink.reset();
        client.downlink.reset();
        onConnected();
      } else if (client.online) {
        client.attempt++;
        client.nextAttemptAt = t + backoffMs(client.attempt, client.random);
      } else {
        client.nextAttemptAt = null;
      }
    };
    tryConnect(this.#viewer, () => {
      this.#viewerConnected();
      this.#emitConnection();
    });
    for (const a of this.#attendees.values()) {
      tryConnect(a.client, () => this.#attendeeConnected(a));
    }
  }

  #attendeeConnected(a: Attendee) {
    const id = a.spec.id;
    const sender = this.#senderState(id);
    sender.connected = true;
    sender.goneAt = null;
    if (!sender.present) {
      sender.present = true;
      this.#forward({ kind: 'presence', friendId: id, connected: true });
    }
    // A stop that could not be sent while offline is sent now.
    if (!a.sharing) this.#sendUp(a, { kind: 'stopped', friendId: id });
  }

  #dropAttendeeSession(a: Attendee) {
    const id = a.spec.id;
    a.client.connected = false;
    const before = this.#inFlight.length;
    this.#inFlight = this.#inFlight.filter((m) => !(m.hop === 'to-server' && m.attendeeId === id));
    this.#stats.lost += before - this.#inFlight.length;
    const sender = this.#server.get(id);
    if (sender?.connected) {
      sender.connected = false;
      // The server notices missing heartbeats after the presence TTL.
      sender.goneAt = this.#elapsedMs + PRESENCE_TTL_MS;
    }
  }

  /** SPEC.md §13: on connect, synchronize friend presence and held last known positions. */
  #viewerConnected() {
    for (const id of this.#attendees.keys()) {
      const sender = this.#server.get(id);
      this.#forward({ kind: 'presence', friendId: id, connected: sender?.present ?? false });
      const held = sender?.held;
      if (held && held.retainUntil !== null && this.now <= held.retainUntil) {
        this.#forward({ ...held, held: true });
      }
    }
  }

  #dropViewerSession() {
    this.#viewer.connected = false;
    const before = this.#inFlight.length;
    this.#inFlight = this.#inFlight.filter((m) => m.hop !== 'to-viewer');
    this.#stats.lost += before - this.#inFlight.length;
  }

  #expirePresence(t: number) {
    for (const [id, sender] of this.#server) {
      if (sender.goneAt === null || t < sender.goneAt) continue;
      sender.goneAt = null;
      sender.present = false;
      this.#forward({ kind: 'presence', friendId: id, connected: false });
    }
  }

  #senderState(id: string): ServerSender {
    let sender = this.#server.get(id);
    if (!sender) {
      sender = {
        connected: false,
        present: false,
        goneAt: null,
        lastTimestamp: -Infinity,
        held: null,
        sharing: true,
      };
      this.#server.set(id, sender);
    }
    return sender;
  }

  // ---------------------------------------------------------------- messages

  #enqueue(entry: Omit<InFlight, 'order'>) {
    const message: InFlight = { ...entry, order: this.#order++ };
    // Keep sorted by arrival time, then by order of creation.
    let i = this.#inFlight.length;
    while (i > 0 && this.#inFlight[i - 1]!.at > message.at) i--;
    this.#inFlight.splice(i, 0, message);
  }

  /** From an attendee's device to the server, if it has a session. */
  #sendUp(a: Attendee, event: OutgoingEvent) {
    if (!a.client.connected) return;
    this.#stats.sent++;
    if (this.transport === 'external') {
      for (const listener of this.#outgoingListeners) listener(a.spec.id, event);
      return;
    }
    const arrivals = a.client.uplink.schedule(this.#elapsedMs);
    this.#stats.duplicated += arrivals.length - 1;
    for (const at of arrivals) {
      this.#enqueue({ at, hop: 'to-server', attendeeId: a.spec.id, event });
    }
  }

  /** A verified friendship, and both directions allow it (SPEC.md §10–11; the server checks this). */
  #visible(a: Attendee): boolean {
    return a.friendship === 'verified' && a.permissions.sharesWithMe && a.permissions.viewing;
  }

  /**
   * From the server to this device, if it has a session (authorization condition 6) and the
   * permissions allow it. `always` is for telling this device to forget a position.
   */
  #forward(event: FriendEvent, always = false) {
    if (!this.#viewer.connected) return;
    const a = this.#attendees.get(event.friendId);
    const stopped = this.#server.get(event.friendId)?.sharing === false;
    if (!always && ((a && !this.#visible(a)) || stopped)) return;
    const arrivals = this.#viewer.downlink.schedule(this.#elapsedMs);
    this.#stats.duplicated += arrivals.length - 1;
    for (const at of arrivals) {
      this.#enqueue({ at, hop: 'to-viewer', attendeeId: event.friendId, event });
    }
  }

  /** SPEC.md §11–13, the parts the server enforces. */
  #serverReceive(message: InFlight) {
    const event = message.event;
    const sender = this.#senderState(message.attendeeId);
    if (event.kind === 'position') {
      const timestamp = event.position.timestamp;
      if (this.now - timestamp > MAX_MESSAGE_AGE_MS) {
        this.#stats.rejectedStale++;
        return;
      }
      if (timestamp <= sender.lastTimestamp) {
        this.#stats.rejectedOutdated++;
        return;
      }
      sender.lastTimestamp = timestamp;
      // As the real server: nothing is held for a recipient who may not see the sender.
      const attendee = this.#attendees.get(message.attendeeId);
      const visible = attendee !== undefined && this.#visible(attendee);
      sender.held = event.retainUntil === null || !visible ? null : event;
      if (!sender.sharing) {
        // Sharing again (the real client sends `startSharing` first): presence is back.
        sender.sharing = true;
        if (sender.present) {
          this.#forward({ kind: 'presence', friendId: message.attendeeId, connected: true });
        }
      }
    } else if (event.kind === 'stopped') {
      sender.held = null;
      if (sender.sharing) {
        sender.sharing = false;
        this.#forward(event, true);
        // Friends must not keep seeing the sender as online.
        if (sender.present) {
          this.#forward({ kind: 'presence', friendId: message.attendeeId, connected: false }, true);
        }
      }
      return;
    }
    this.#forward(event);
  }

  #deliver(t: number) {
    while (this.#inFlight.length && this.#inFlight[0]!.at <= t) {
      const message = this.#inFlight.shift()!;
      const a = this.#attendees.get(message.attendeeId);
      if (message.hop === 'send') {
        if (a?.sharing && message.event.kind !== 'presence') this.#sendUp(a, message.event);
      } else if (message.hop === 'to-server') {
        this.#serverReceive(message);
      } else {
        this.#stats.delivered++;
        // Held positions are old on purpose; only live ones measure the network.
        if (message.event.kind === 'position' && !message.event.held) {
          const age = this.now - message.event.position.timestamp;
          this.#stats.maxDelayMs = Math.max(this.#stats.maxDelayMs, age);
        }
        for (const listener of this.#listeners) listener(message.event);
      }
    }
  }

  // ---------------------------------------------------------------- movement and sensors

  #move(a: Attendee, t: number) {
    if (a.walker) {
      a.walkedSeconds += TICK_MS / 1000;
      const position = a.walker.at(a.walkedSeconds);
      a.truth = { levelId: position.levelId, point: position.point };
      if (position.done) {
        a.walker = null;
        const [min, max] = 'pauseSeconds' in a.behavior ? a.behavior.pauseSeconds : [0, 0];
        a.pausedUntil = t + a.random.range(min, max) * 1000;
      }
      return;
    }
    if (t < a.pausedUntil) return;
    const target = this.#nextTarget(a);
    if (!target) return;
    const result = findRoute(this.world.nav, a.truth, target, a.spec.route);
    if (result.ok && result.route.lengthMeters > 0.5) {
      a.walker = new RouteWalker(result.route, a.speed);
      a.walkedSeconds = 0;
    } else {
      a.pausedUntil = t + 5_000; // try again (wander picks another place)
    }
  }

  #nextTarget(a: Attendee): Target | null {
    const behavior = a.behavior;
    switch (behavior.kind) {
      case 'stationary':
        return null;
      case 'wander': {
        // Mostly stay on the same floor, sometimes change floors.
        const levelId = a.random.chance(0.75) ? a.truth.levelId : undefined;
        return a.random.chance(0.6)
          ? this.world.randomPlace(a.random, levelId)
          : this.world.randomPoint(a.random, levelId);
      }
      case 'waypoints': {
        if (a.waypointIndex >= behavior.targets.length) {
          if (!behavior.loop || behavior.targets.length === 0) {
            a.behavior = { kind: 'stationary' };
            return null;
          }
          a.waypointIndex = 0;
        }
        return behavior.targets[a.waypointIndex++]!;
      }
    }
  }

  #measure(a: Attendee, t: number) {
    const p = a.positioning;
    if (p.driftMetersPerMinute > 0) {
      a.driftHeading += a.random.gaussian() * 0.05;
      const step = (p.driftMetersPerMinute / 60) * (TICK_MS / 1000);
      a.drift = [
        a.drift[0] + Math.cos(a.driftHeading) * step,
        a.drift[1] + Math.sin(a.driftHeading) * step,
      ];
    }
    if (t < a.nextReadingAt) return;
    a.nextReadingAt = t + p.updateIntervalMs * a.random.range(0.9, 1.1);
    if (t < a.sensorLostUntil || a.random.chance(p.missingProbability)) return;
    const position: Position = {
      levelId: a.truth.levelId,
      point: [
        a.truth.point[0] + a.drift[0] + a.random.gaussian() * p.noiseMeters,
        a.truth.point[1] + a.drift[1] + a.random.gaussian() * p.noiseMeters,
      ],
      accuracyMeters: p.accuracyMeters,
      timestamp: this.startTime + t,
      source: 'simulated',
    };
    a.reported = position;
    if (!a.sharing) return;
    // Reduced on the device, before it leaves (SPEC.md §11, "Location precision").
    const shared =
      a.permissions.precision === 'approximate'
        ? (this.#approximator ??= createApproximator(this.world.model))(position)
        : position;
    const retain = a.retentionMs !== null && !a.permissions.onlyWhileActive;
    this.#enqueue({
      at: t + p.delayMs,
      hop: 'send',
      attendeeId: a.spec.id,
      event: {
        kind: 'position',
        friendId: a.spec.id,
        position: shared,
        retainUntil: retain ? position.timestamp + a.retentionMs! : null,
      },
    });
  }

  #emitRoster() {
    for (const listener of this.#rosterListeners) listener();
  }

  #emitConnection() {
    const state = this.connectionState;
    if (state === this.#lastConnectionState) return;
    this.#lastConnectionState = state;
    for (const listener of this.#connectionListeners) listener(state);
  }
}
