/*
 * The field log: what the phone's sensors reported during a walk through the venue, for
 * measuring how well positioning works there (development only, never in production builds;
 * `scripts/check-release.ts` looks for FORMAT). It holds the device's real coordinates, so it
 * stays on the phone and the development machine (`.cache/field-logs/`), never in git.
 */

export const FORMAT = 'event-map/field-log/v1';

export interface SessionInfo {
  id: string;
  /** ISO time the recording started. */
  startedAt: string;
  userAgent: string;
  eventId: string;
  /** Origin of the venue's local coordinates (OSM outline model), to convert `own` points. */
  venueOrigin: { lat: number; lon: number } | null;
}

/** `t`: milliseconds since the recording started. */
export type FieldEvent = { t: number } & (
  | { type: 'start' | 'stop' }
  | {
      type: 'fix';
      lat: number;
      lon: number;
      accuracy: number;
      altitude: number | null;
      altitudeAccuracy: number | null;
      heading: number | null;
      speed: number | null;
    }
  | { type: 'fix-error'; code: number; message: string }
  | {
      type: 'orientation';
      alpha: number;
      beta: number;
      gamma: number;
      absolute: boolean;
      compass: number | null;
      compassAccuracy: number | null;
      /** What the app's heading estimator made of it. */
      heading: number | null;
      screenAngle: number;
    }
  | { type: 'step'; lengthMeters: number }
  | {
      type: 'own';
      levelId: string;
      point: [number, number];
      accuracy: number;
      source: string;
      /** `point` in WGS84, where the venue has an origin. */
      lat: number | null;
      lon: number | null;
    }
  /** A ride the app's detectors found (absent in older recordings); same clock as `t`. */
  | {
      type: 'ride';
      /** Absent in recordings from before elevators were detected: an escalator. */
      kind?: 'escalator' | 'elevator';
      direction: 'up' | 'down';
      startedAt: number;
      endedAt: number;
      /** Elevators: the measured height (metres). */
      height?: number;
    }
  /**
   * The app's walk mode, whenever it changes (absent in older recordings): only while it is
   * `on` do steps move the own position, `correction` degrees right of the compass.
   */
  | { type: 'walk-mode'; on: boolean; following: boolean; correction: number }
  | { type: 'note'; text: string }
  | { type: 'visibility'; visible: boolean }
  | { type: 'online'; online: boolean }
  | { type: 'sensor'; sensor: 'location' | 'orientation' | 'motion' | 'wake-lock'; status: string }
);

/** A slice of the recording, saved as it goes so that a reload loses at most a few seconds. */
export interface Chunk {
  sessionId: string;
  events: FieldEvent[];
  /** Acceleration magnitude (m/s², with gravity): `[t, value, t, value, …]`. */
  motion: number[];
  /** Every motion event in full, `IMU_FIELDS` numbers each (absent in older recordings). */
  imu?: number[];
}

/**
 * The numbers of one motion event in `imu`, in order: time (ms since start); acceleration
 * with gravity along the device's x, y, z (m/s²); rotation rate around z, x, y (°/s, the
 * gyroscope: `rotationRate.alpha`, `beta`, `gamma`); acceleration without gravity along x,
 * y, z (m/s², `acceleration`: the device's own sensor fusion takes gravity out, cleaner
 * for the ups and downs of lifts). Null where the device does not report a value.
 */
export const IMU_FIELDS = [
  't',
  'ax',
  'ay',
  'az',
  'gAlpha',
  'gBeta',
  'gGamma',
  'lx',
  'ly',
  'lz',
] as const;

export interface FieldLog {
  format: typeof FORMAT;
  session: SessionInfo;
  events: FieldEvent[];
  motion: number[];
  /** See `IMU_FIELDS`. */
  imu: number[];
  imuFields: typeof IMU_FIELDS;
}

/** One log from the saved chunks, in recording order. */
export function assemble(session: SessionInfo, chunks: readonly Chunk[]): FieldLog {
  const own = chunks.filter((chunk) => chunk.sessionId === session.id);
  return {
    format: FORMAT,
    session,
    events: own.flatMap((chunk) => chunk.events).sort((a, b) => a.t - b.t),
    motion: own.flatMap((chunk) => chunk.motion),
    imu: own.flatMap((chunk) => chunk.imu ?? []),
    imuFields: IMU_FIELDS,
  };
}

export interface Summary {
  durationMs: number;
  fixes: number;
  /** Median accuracy of the location fixes (m). */
  medianAccuracy: number | null;
  bestAccuracy: number | null;
  orientationSamples: number;
  steps: number;
  ownPositions: number;
  notes: number;
}

export function summarize(events: readonly FieldEvent[]): Summary {
  const accuracies = events
    .flatMap((event) => (event.type === 'fix' ? [event.accuracy] : []))
    .sort((a, b) => a - b);
  const count = (type: FieldEvent['type']) => events.filter((event) => event.type === type).length;
  return {
    durationMs: events.length ? events[events.length - 1]!.t - events[0]!.t : 0,
    fixes: accuracies.length,
    medianAccuracy: accuracies.length ? accuracies[Math.floor(accuracies.length / 2)]! : null,
    bestAccuracy: accuracies[0] ?? null,
    orientationSamples: count('orientation'),
    steps: count('step'),
    ownPositions: count('own'),
    notes: count('note'),
  };
}

/** A file name the development server accepts: the session ID only. */
export function isSessionId(value: string): boolean {
  return /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/.test(value);
}

/** `20261217-143005-k3f9`: sortable, and readable on the Mac. */
export function newSessionId(now: Date, random: () => number = Math.random): string {
  const pad = (n: number, size = 2) => String(n).padStart(size, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = Array.from({ length: 4 }, () =>
    '0123456789abcdefghijklmnopqrstuvwxyz'.charAt(Math.floor(random() * 36)),
  ).join('');
  return `${date}-${time}-${suffix}`;
}
