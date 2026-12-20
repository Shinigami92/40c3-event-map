/*
 * Replay protection on the recipient's device (docs/CRYPTOGRAPHY.md, "Replay protection").
 * Per sender it remembers the newest accepted envelope and the highest sequence of recent
 * sessions. The state survives a restart of the app (IndexedDB); it is written behind, so a
 * crash can lose the last moments, which the freshness rule still covers.
 */

/** A live envelope is at most this old on arrival. */
export const MAX_ENVELOPE_AGE_MS = 15_000;
/** And at most this far ahead of this device's clock. */
export const MAX_CLOCK_SKEW_MS = 5_000;
/** An unseen session may be this much older than the newest accepted timestamp (clock
 * corrections on the sender's device). */
export const SESSION_SLACK_MS = 5_000;
/** Sessions remembered per sender. */
export const MAX_SESSIONS = 8;

export interface ReplayState {
  /** The newest envelope accepted from the sender. */
  newest: { timestamp: number; sessionId: string; sequence: number } | null;
  /**
   * Whether the server may deliver `newest` again as the held last known position: the app
   * forgets positions when it restarts. False once the sender stopped sharing.
   */
  redeliver: boolean;
  /** Highest sequence per session, least recently used first. */
  sessions: { sessionId: string; sequence: number }[];
}

export interface ReplayStore {
  all(): Promise<[senderId: string, state: ReplayState][]>;
  save(senderId: string, state: ReplayState): Promise<void>;
  remove(senderId: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryReplayStore implements ReplayStore {
  readonly #states = new Map<string, ReplayState>();
  async all() {
    return [...this.#states].map(
      ([id, state]) => [id, structuredClone(state)] as [string, ReplayState],
    );
  }
  async save(senderId: string, state: ReplayState) {
    this.#states.set(senderId, structuredClone(state));
  }
  async remove(senderId: string) {
    this.#states.delete(senderId);
  }
  async clear() {
    this.#states.clear();
  }
}

/** The fields of an envelope the rule looks at. All of them are signed. */
export interface ReplayFields {
  sessionId: string;
  sequence: number;
  timestamp: number;
  retainUntil: number | null;
}

export type ReplayProblem =
  /** Further ahead of this device's clock than clocks differ. */
  | 'future'
  /** Not above the highest sequence of its session. */
  | 'replayed'
  /** A session not seen before, older than what was already accepted. */
  | 'old-session'
  /** Too old to be live, and the sender's retention is off or over. */
  | 'expired'
  /** A held position that is not newer than what was already accepted. */
  | 'outdated';

export type ReplayVerdict =
  { ok: true; kind: 'live' | 'held' } | { ok: false; problem: ReplayProblem };

const empty = (): ReplayState => ({ newest: null, redeliver: false, sessions: [] });

export class ReplayGuard {
  readonly #store: ReplayStore;
  readonly #states = new Map<string, ReplayState>();
  readonly #dirty = new Set<string>();
  /** Senders whose newest position this run of the app already has. */
  readonly #shown = new Set<string>();
  #loaded: Promise<void> | null = null;

  constructor(store: ReplayStore) {
    this.#store = store;
  }

  /** Reads the stored state. Nothing may be checked before this resolved. */
  ready(): Promise<void> {
    this.#loaded ??= this.#store.all().then((entries) => {
      for (const [senderId, state] of entries) {
        if (!this.#states.has(senderId)) this.#states.set(senderId, state);
      }
    });
    return this.#loaded;
  }

  /**
   * Whether an envelope may be accepted, and as what. Live or held follows from its age,
   * never from what the server says. Changes nothing: `record` does, once the envelope
   * decrypted and its signature verified.
   */
  check(senderId: string, envelope: ReplayFields, now: number): ReplayVerdict {
    const state = this.#states.get(senderId) ?? empty();
    const { sessionId, sequence, timestamp, retainUntil } = envelope;
    if (timestamp - now > MAX_CLOCK_SKEW_MS) return { ok: false, problem: 'future' };
    const newest = state.newest;
    const live = now - timestamp <= MAX_ENVELOPE_AGE_MS;
    // The newest accepted envelope itself, once more after the app started again: positions
    // are not stored on the device, so until then it has none to show.
    const again =
      state.redeliver &&
      !this.#shown.has(senderId) &&
      newest !== null &&
      // A session never uses a sequence number twice, so this names one envelope.
      newest.sessionId === sessionId &&
      newest.sequence === sequence;
    if (!live) {
      if (retainUntil === null || retainUntil < now) return { ok: false, problem: 'expired' };
      if (again) return { ok: true, kind: 'held' };
      if (newest && timestamp <= newest.timestamp) return { ok: false, problem: 'outdated' };
    } else if (again) {
      return { ok: true, kind: 'live' };
    }
    const session = state.sessions.find((s) => s.sessionId === sessionId);
    if (session) {
      if (sequence <= session.sequence) return { ok: false, problem: 'replayed' };
    } else if (live && newest && timestamp < newest.timestamp - SESSION_SLACK_MS) {
      return { ok: false, problem: 'old-session' };
    }
    return { ok: true, kind: live ? 'live' : 'held' };
  }

  /** Remembers an accepted envelope. */
  record(senderId: string, envelope: ReplayFields): void {
    const state = this.#states.get(senderId) ?? empty();
    const { sessionId, sequence, timestamp } = envelope;
    const known = state.sessions.find((s) => s.sessionId === sessionId);
    const highest = Math.max(sequence, known?.sequence ?? 0);
    state.sessions = state.sessions.filter((s) => s.sessionId !== sessionId);
    state.sessions.push({ sessionId, sequence: highest });
    if (state.sessions.length > MAX_SESSIONS) state.sessions.shift();
    if (!state.newest || timestamp >= state.newest.timestamp) {
      state.newest = { timestamp, sessionId, sequence };
    }
    state.redeliver = true;
    this.#shown.add(senderId);
    this.#states.set(senderId, state);
    this.#dirty.add(senderId);
  }

  /**
   * The sender stopped sharing: its last position must not come back. Waits for the stored
   * state, so that a notice that is the first message after a start is not lost and the
   * stored state does not then let the position come back once more (review of 2026-12-20,
   * C10).
   */
  async stopped(senderId: string): Promise<void> {
    await this.ready();
    const state = this.#states.get(senderId);
    if (!state?.redeliver) return;
    state.redeliver = false;
    this.#dirty.add(senderId);
  }

  /** No longer a friend: forget everything about the sender. */
  async forget(senderId: string): Promise<void> {
    await this.ready();
    this.#states.delete(senderId);
    this.#shown.delete(senderId);
    this.#dirty.delete(senderId);
    await this.#store.remove(senderId);
  }

  /** The identity was deleted on this device: forgets everything, here and in the store. */
  async clear(): Promise<void> {
    await this.ready();
    this.#states.clear();
    this.#shown.clear();
    await this.#store.clear();
  }

  /** Writes what changed. Call it every few seconds and when the page is hidden. */
  async flush(): Promise<void> {
    const dirty = [...this.#dirty];
    this.#dirty.clear();
    for (const senderId of dirty) {
      const state = this.#states.get(senderId);
      if (!state) continue;
      try {
        await this.#store.save(senderId, state);
      } catch (error) {
        this.#dirty.add(senderId);
        throw error;
      }
    }
  }
}
