import type { FriendEvent, FriendProfile, Position } from '@event-map/positioning';
import { findRoute } from '@event-map/routing';
import { createRandom, type Random } from './random.ts';
import { RouteWalker } from './walker.ts';
import type { SimWorld, Target } from './world.ts';

/*
 * Simulated attendees for development (SPEC.md §8).
 *
 * Today this runs in the browser and feeds friend events straight into the app's friend
 * store, because identities, encryption and the WebSocket server do not exist yet. Once
 * they do, the same attendees drive synthetic clients through the real path (§8.3); the
 * movement and positioning models here stay the same.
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
  /** Delay between measuring and delivery to friends (network and processing). */
  delayMs: number;
}

export const DEFAULT_POSITIONING: PositioningSettings = {
  updateIntervalMs: 1_000,
  noiseMeters: 0.8,
  accuracyMeters: 3,
  driftMetersPerMinute: 0,
  missingProbability: 0,
  delayMs: 150,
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
  connected?: boolean;
  sharing?: boolean;
  /** How long friends keep the last known position; null = off. Default 1 hour. */
  retentionMs?: number | null;
}

export type TimelineAction =
  | { kind: 'connect' }
  | { kind: 'disconnect' }
  | { kind: 'start-sharing' }
  | { kind: 'stop-sharing' }
  | { kind: 'sensor-loss'; seconds: number }
  | { kind: 'positioning'; settings: Partial<PositioningSettings> }
  /** A sudden correction: the accumulated drift disappears at once. */
  | { kind: 'reset-drift' };

export interface TimelineEntry {
  atSeconds: number;
  attendeeId: string;
  action: TimelineAction;
}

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
  connected: boolean;
  sharing: boolean;
  retentionMs: number | null;
  sensorLost: boolean;
  positioning: PositioningSettings;
}

interface Attendee {
  spec: AttendeeSpec;
  random: Random;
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
  connected: boolean;
  sharing: boolean;
  retentionMs: number | null;
}

interface Pending {
  at: number;
  order: number;
  attendeeId: string;
  event: FriendEvent;
}

export interface SimulationOptions {
  world: SimWorld;
  seed: number;
  /** Simulated wall-clock time at the start (ms since epoch). */
  startTime: number;
  attendees: AttendeeSpec[];
  timeline?: TimelineEntry[];
}

export class Simulation {
  readonly world: SimWorld;
  readonly seed: number;
  readonly startTime: number;
  #elapsedMs = 0;
  #carryMs = 0;
  #random: Random;
  #attendees = new Map<string, Attendee>();
  #timeline: TimelineEntry[];
  #timelineIndex = 0;
  #pending: Pending[] = [];
  #order = 0;
  #listeners = new Set<(event: FriendEvent) => void>();
  #rosterListeners = new Set<() => void>();

  constructor(options: SimulationOptions) {
    this.world = options.world;
    this.seed = options.seed;
    this.startTime = options.startTime;
    this.#random = createRandom(options.seed);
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

  /** Synthetic identities for the friend list. */
  profiles(): FriendProfile[] {
    return [...this.#attendees.values()].map(({ spec }) => ({
      id: spec.id,
      name: spec.name,
      color: spec.color,
      simulated: true,
    }));
  }

  onEvent(listener: (event: FriendEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called when attendees are added or removed. */
  onRosterChange(listener: () => void): () => void {
    this.#rosterListeners.add(listener);
    return () => this.#rosterListeners.delete(listener);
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
      connected: a.connected,
      sharing: a.sharing,
      retentionMs: a.retentionMs,
      sensorLost: a.sensorLostUntil > this.#elapsedMs,
      positioning: { ...a.positioning },
    }));
  }

  // ---------------------------------------------------------------- controls (dev panel)

  add(spec: AttendeeSpec): void {
    if (this.#attendees.has(spec.id)) throw new Error(`duplicate attendee ${spec.id}`);
    const random = this.#random.fork(spec.id);
    const attendee: Attendee = {
      spec,
      random,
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
      connected: spec.connected ?? true,
      sharing: spec.sharing ?? true,
      retentionMs: spec.retentionMs === undefined ? DEFAULT_RETENTION_MS : spec.retentionMs,
    };
    this.#attendees.set(spec.id, attendee);
    if (attendee.connected)
      this.#queue(attendee, 0, { kind: 'presence', friendId: spec.id, connected: true });
    this.#emitRoster();
  }

  remove(id: string): void {
    if (!this.#attendees.delete(id)) return;
    this.#pending = this.#pending.filter((p) => p.attendeeId !== id);
    // Removing a friend forgets them (SPEC.md §10), which the roster change does.
    this.#emitRoster();
  }

  setConnected(id: string, connected: boolean): void {
    const a = this.#attendees.get(id);
    if (!a || a.connected === connected) return;
    a.connected = connected;
    // A reconnect within the presence TTL cancels the pending "gone".
    this.#dropPending(id, 'presence');
    if (connected) {
      this.#queue(a, 0, { kind: 'presence', friendId: id, connected: true });
    } else {
      // Positions in flight are lost; the server notices after the presence TTL.
      this.#dropPending(id, 'position');
      this.#queue(a, PRESENCE_TTL_MS, { kind: 'presence', friendId: id, connected: false });
    }
  }

  setSharing(id: string, sharing: boolean): void {
    const a = this.#attendees.get(id);
    if (!a || a.sharing === sharing) return;
    a.sharing = sharing;
    if (!sharing) {
      this.#dropPending(id, 'position');
      // SPEC.md §11: stopping deletes the held last known position at once.
      this.#queue(a, 0, { kind: 'stopped', friendId: id });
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

  // ---------------------------------------------------------------- internals

  #tick() {
    const t = this.#elapsedMs;
    while (this.#timelineIndex < this.#timeline.length) {
      const entry = this.#timeline[this.#timelineIndex]!;
      if (entry.atSeconds * 1000 > t) break;
      this.#timelineIndex++;
      this.#apply(entry);
    }
    for (const a of this.#attendees.values()) {
      this.#move(a, t);
      this.#measure(a, t);
    }
    this.#deliver(t);
  }

  #apply({ attendeeId: id, action }: TimelineEntry) {
    switch (action.kind) {
      case 'connect':
        return this.setConnected(id, true);
      case 'disconnect':
        return this.setConnected(id, false);
      case 'start-sharing':
        return this.setSharing(id, true);
      case 'stop-sharing':
        return this.setSharing(id, false);
      case 'sensor-loss':
        return this.loseSensor(id, action.seconds);
      case 'positioning':
        return this.setPositioning(id, action.settings);
      case 'reset-drift':
        return this.resetDrift(id);
    }
  }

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
    const result = findRoute(this.world.nav, a.truth, target);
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
    if (!a.connected || !a.sharing) return;
    this.#queue(a, p.delayMs * a.random.range(0.5, 1.5), {
      kind: 'position',
      friendId: a.spec.id,
      position,
      retainUntil: a.retentionMs === null ? null : position.timestamp + a.retentionMs,
    });
  }

  #queue(a: Attendee, delayMs: number, event: FriendEvent) {
    const entry: Pending = {
      at: this.#elapsedMs + delayMs,
      order: this.#order++,
      attendeeId: a.spec.id,
      event,
    };
    // Keep sorted by delivery time, then by order of creation.
    let i = this.#pending.length;
    while (i > 0 && this.#pending[i - 1]!.at > entry.at) i--;
    this.#pending.splice(i, 0, entry);
  }

  #dropPending(id: string, kind: FriendEvent['kind']) {
    this.#pending = this.#pending.filter((p) => p.attendeeId !== id || p.event.kind !== kind);
  }

  #deliver(t: number) {
    let count = 0;
    while (count < this.#pending.length && this.#pending[count]!.at <= t) count++;
    if (count === 0) return;
    const due = this.#pending.splice(0, count);
    for (const { event } of due) for (const listener of this.#listeners) listener(event);
  }

  #emitRoster() {
    for (const listener of this.#rosterListeners) listener();
  }
}
