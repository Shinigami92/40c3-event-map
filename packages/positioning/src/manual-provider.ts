import type { Point2D } from '@event-map/venue-model';
import {
  MANUAL_ACCURACY,
  type Position,
  type PositionListener,
  type PositionProvider,
} from './position.ts';

/** Minimal storage interface (satisfied by `sessionStorage`), injectable for tests. */
export interface PositionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ManualPositionOptions {
  /**
   * Keeps the current position across reloads of the same tab. Only the current value is
   * stored, never a history; use `sessionStorage` so it is gone when the tab is closed.
   */
  storage?: PositionStorage;
  storageKey?: string;
  /** Stored positions older than this are discarded on start. */
  maxStoredAgeMs?: number;
  now?: () => number;
}

const clampAccuracy = (meters: number) =>
  Math.min(MANUAL_ACCURACY.max, Math.max(MANUAL_ACCURACY.min, Math.round(meters)));

const isPoint = (value: unknown): value is Point2D =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((n) => typeof n === 'number' && Number.isFinite(n));

/** The user places themselves on the map (SPEC.md §7, "Manual fallback"). */
export class ManualPositionProvider implements PositionProvider {
  readonly source = 'manual' as const;
  #position: Position | null = null;
  readonly #listeners = new Set<PositionListener>();
  readonly #storage: PositionStorage | undefined;
  readonly #storageKey: string;
  readonly #maxStoredAgeMs: number;
  readonly #now: () => number;

  constructor(options: ManualPositionOptions = {}) {
    this.#storage = options.storage;
    this.#storageKey = options.storageKey ?? 'event-map:manual-position';
    this.#maxStoredAgeMs = options.maxStoredAgeMs ?? 2 * 60 * 60_000;
    this.#now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    const restored = this.#restore();
    if (restored) this.#emit(restored);
  }

  async stop(): Promise<void> {
    this.#listeners.clear();
  }

  getCurrentPosition(): Position | null {
    return this.#position;
  }

  onPositionUpdate(listener: PositionListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Sets (or moves) the position. Keeps the previous accuracy unless one is given.
   * `location`: the point came from the device's location service instead of a tap.
   */
  set(
    levelId: string,
    point: Point2D,
    accuracyMeters?: number,
    source: 'manual' | 'location' = 'manual',
  ): Position {
    if (!isPoint(point)) throw new Error('invalid point');
    const position: Position = {
      levelId,
      point: [point[0], point[1]],
      // After walking, the accuracy has grown with the distance; a new fix starts afresh.
      accuracyMeters: clampAccuracy(
        accuracyMeters ??
          (this.#position?.source === 'steps' ? undefined : this.#position?.accuracyMeters) ??
          MANUAL_ACCURACY.default,
      ),
      timestamp: this.#now(),
      source,
    };
    this.#emit(position);
    return position;
  }

  /**
   * Moves the position after the user walked (dead reckoning), on the same level. The
   * position then counts as estimated from steps; its fix time stays that of the last
   * manual placement or confirmation.
   */
  walk(point: Point2D, accuracyMeters: number): Position | null {
    const previous = this.#position;
    if (!previous || !isPoint(point)) return null;
    const position: Position = {
      levelId: previous.levelId,
      point: [point[0], point[1]],
      accuracyMeters: Math.min(MANUAL_ACCURACY.max, Math.max(MANUAL_ACCURACY.min, accuracyMeters)),
      timestamp: this.#now(),
      source: 'steps',
      fixedAt: previous.fixedAt ?? previous.timestamp,
    };
    this.#emit(position);
    return position;
  }

  /** Changes how sure the user is, without moving the position. */
  setAccuracy(accuracyMeters: number): Position | null {
    if (!this.#position) return null;
    const position: Position = {
      ...this.#position,
      accuracyMeters: clampAccuracy(accuracyMeters),
    };
    this.#emit(position);
    return position;
  }

  /** The user confirms they are still here; refreshes the timestamp (a new fix). */
  confirm(): Position | null {
    if (!this.#position) return null;
    const { fixedAt: _, ...rest } = this.#position;
    const position: Position = {
      ...rest,
      accuracyMeters: clampAccuracy(rest.accuracyMeters),
      timestamp: this.#now(),
      source: 'manual',
    };
    this.#emit(position);
    return position;
  }

  clear(): void {
    this.#emit(null);
  }

  #emit(position: Position | null) {
    this.#position = position;
    this.#persist(position);
    for (const listener of this.#listeners) listener(position);
  }

  #persist(position: Position | null) {
    if (!this.#storage) return;
    try {
      if (position) this.#storage.setItem(this.#storageKey, JSON.stringify(position));
      else this.#storage.removeItem(this.#storageKey);
    } catch {
      // Storage can be full or blocked (private mode); the position still works in memory.
    }
  }

  #restore(): Position | null {
    let raw: string | null = null;
    try {
      raw = this.#storage?.getItem(this.#storageKey) ?? null;
    } catch {
      return null;
    }
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as Partial<Position>;
      const valid =
        typeof value.levelId === 'string' &&
        isPoint(value.point) &&
        typeof value.accuracyMeters === 'number' &&
        typeof value.timestamp === 'number' &&
        (value.source === 'manual' || value.source === 'location' || value.source === 'steps') &&
        (value.fixedAt === undefined || typeof value.fixedAt === 'number') &&
        this.#now() - value.timestamp <= this.#maxStoredAgeMs;
      if (valid) return value as Position;
    } catch {
      // Ignore malformed data.
    }
    this.#persist(null);
    return null;
  }
}
