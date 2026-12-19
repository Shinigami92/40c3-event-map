import type { Point2D } from '@event-map/venue-model';

/**
 * Where a position estimate comes from. The UI must always show this to the user.
 * `steps`: set manually, then moved by counting the user's steps (dead reckoning).
 * `location`: from the device's location service (satellites, Wi-Fi, cell towers), taken once.
 */
export type PositionSource = 'manual' | 'location' | 'steps' | 'sensor' | 'simulated';

/**
 * A position estimate in venue coordinates (SPEC.md §7). Never exact: `accuracyMeters`
 * is the radius the user should see around it.
 */
export interface Position {
  levelId: string;
  /** Venue coordinates in metres: x east, y north. */
  point: Point2D;
  accuracyMeters: number;
  /** When this estimate was made (ms since epoch). */
  timestamp: number;
  source: PositionSource;
  /**
   * For `steps`: when the user last set or confirmed the position. Dead reckoning drifts,
   * so the age that matters is the age of that fix, not of the last step.
   */
  fixedAt?: number;
  /** Reduced on the sender's device to a room, area or grid cell (SPEC.md §11). */
  approximate?: boolean;
  /**
   * A friend's position that their device marked as possibly outdated when it sent it. Its
   * `timestamp` is the time of sending, so it cannot say how old the fix is.
   */
  outdated?: boolean;
}

export type PositionListener = (position: Position | null) => void;

export interface PositionProvider {
  readonly source: PositionSource;
  start(): Promise<void>;
  stop(): Promise<void>;
  getCurrentPosition(): Position | null;
  /** Called with every new estimate, and with `null` when the position is cleared. */
  onPositionUpdate(listener: PositionListener): () => void;
}

/** Accuracy limits for positions set by hand, in metres. */
export const MANUAL_ACCURACY = { min: 2, default: 5, max: 50 } as const;

/**
 * After this long, a manual position is shown as possibly outdated and the user is asked
 * to confirm or move it. People move around; a pin set hours ago is not where they are.
 */
export const MANUAL_REVIEW_AFTER_MINUTES = 30;

export function positionAgeMinutes(position: Position, now: number): number {
  return Math.max(0, (now - position.timestamp) / 60_000);
}

/** Minutes since the user last set or confirmed the position themselves. */
export function fixAgeMinutes(position: Position, now: number): number {
  return Math.max(0, (now - (position.fixedAt ?? position.timestamp)) / 60_000);
}

export function isPossiblyOutdated(position: Position, now: number): boolean {
  return (
    position.outdated === true ||
    ((position.source === 'manual' ||
      position.source === 'location' ||
      position.source === 'steps') &&
      fixAgeMinutes(position, now) >= MANUAL_REVIEW_AFTER_MINUTES)
  );
}
