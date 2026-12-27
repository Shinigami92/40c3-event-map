import {
  HeadingEstimator,
  LiftDetector,
  RideDetector,
  StepDetector,
  upwardAcceleration,
  type Position,
} from '@event-map/positioning';
import { localProjection } from '@event-map/venue-model';
import { computed, ref, shallowRef } from 'vue';
import {
  assemble,
  newSessionId,
  type Chunk,
  type FieldEvent,
  type SessionInfo,
} from '../../field/log';

/*
 * Records what the sensors report while walking through the venue: location fixes, the
 * compass, the accelerometer (for steps) and the positions the user sets by hand as ground
 * truth. Development only (`import.meta.dev`): production builds contain none of it.
 *
 * Saved to IndexedDB every few seconds, so a reload or a crash loses at most that much.
 * Sent to the development machine (`/__field-log`) or shared as a file, on request only.
 */

const DATABASE = 'event-map-field-log';
const SESSIONS = 'sessions';
const CHUNKS = 'chunks';
const FLUSH_EVERY_MS = 5_000;
const ORIENTATION_EVERY_MS = 200;

type Status = 'off' | 'starting' | 'active' | 'denied' | 'unavailable' | 'error';
interface IosOrientationEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}
type PermissionAsk = { requestPermission?: () => Promise<'granted' | 'denied'> };

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

let opened: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const opening = indexedDB.open(DATABASE, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(SESSIONS, { keyPath: 'id' });
      opening.result.createObjectStore(CHUNKS, { autoIncrement: true });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  return opened;
}
async function store(name: string, mode: IDBTransactionMode) {
  return (await database()).transaction(name, mode).objectStore(name);
}

const round = (value: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};
const screenAngle = () => {
  const angle = window.screen?.orientation?.angle;
  return typeof angle === 'number' ? angle : 0;
};

function createRecorder() {
  const session = shallowRef<SessionInfo | null>(null);
  const sensors = ref<Record<'location' | 'orientation' | 'motion' | 'wakeLock', Status>>({
    location: 'off',
    orientation: 'off',
    motion: 'off',
    wakeLock: 'off',
  });
  const live = ref({
    fixes: 0,
    lastAccuracy: null as number | null,
    lastFixAt: null as number | null,
    heading: null as number | null,
    compassAccuracy: null as number | null,
    orientationSamples: 0,
    motionSamples: 0,
    steps: 0,
    lastRide: null as string | null,
    rides: 0,
    ownPositions: 0,
    notes: 0,
    savedEvents: 0,
  });
  const saved = shallowRef<SessionInfo[]>([]);
  const error = ref<string | null>(null);

  let t0 = 0;
  let events: FieldEvent[] = [];
  let motion: number[] = [];
  let imu: number[] = [];
  let watchId: number | null = null;
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let lastOrientation = -Infinity;
  let wakeLock: { release(): Promise<void> } | null = null;
  const estimator = new HeadingEstimator();
  const steps = new StepDetector();
  const rides = new RideDetector();
  const lifts = new LiftDetector();

  const now = () => round(performance.now() - t0, 1);
  function record(event: FieldEvent) {
    events.push(event);
  }

  function onFix(p: GeolocationPosition) {
    const c = p.coords;
    record({
      t: now(),
      type: 'fix',
      lat: c.latitude,
      lon: c.longitude,
      accuracy: round(c.accuracy, 1),
      altitude: c.altitude,
      altitudeAccuracy: c.altitudeAccuracy,
      heading: c.heading,
      speed: c.speed,
    });
    sensors.value.location = 'active';
    live.value.fixes += 1;
    live.value.lastAccuracy = round(c.accuracy, 1);
    live.value.lastFixAt = Date.now();
  }
  function onFixError(e: GeolocationPositionError) {
    record({ t: now(), type: 'fix-error', code: e.code, message: e.message });
    if (e.code === e.PERMISSION_DENIED) sensors.value.location = 'denied';
  }

  function onOrientation(event: Event) {
    const e = event as IosOrientationEvent;
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    sensors.value.orientation = 'active';
    const absolute = event.type === 'deviceorientationabsolute' || e.absolute;
    const sample = {
      alpha: e.alpha,
      beta: e.beta,
      gamma: e.gamma,
      absolute,
      webkitCompassHeading: e.webkitCompassHeading ?? null,
      webkitCompassAccuracy: e.webkitCompassAccuracy ?? null,
    };
    const angle = screenAngle();
    const heading = estimator.update(sample, angle, event.timeStamp);
    live.value.heading = heading === null ? null : Math.round(heading);
    live.value.compassAccuracy = sample.webkitCompassAccuracy;
    const t = performance.now();
    if (t - lastOrientation < ORIENTATION_EVERY_MS) return;
    lastOrientation = t;
    live.value.orientationSamples += 1;
    record({
      t: now(),
      type: 'orientation',
      alpha: round(e.alpha, 2),
      beta: round(e.beta, 2),
      gamma: round(e.gamma, 2),
      absolute,
      compass: sample.webkitCompassHeading === null ? null : round(sample.webkitCompassHeading, 2),
      compassAccuracy: sample.webkitCompassAccuracy,
      heading: heading === null ? null : round(heading, 2),
      screenAngle: angle,
    });
  }

  function onMotion(event: DeviceMotionEvent) {
    const a = event.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    sensors.value.motion = 'active';
    const magnitude = Math.hypot(a.x, a.y, a.z);
    motion.push(round(event.timeStamp - t0, 1), round(magnitude, 3));
    const r = event.rotationRate;
    const l = event.acceleration;
    imu.push(
      round(event.timeStamp - t0, 1),
      round(a.x, 3),
      round(a.y, 3),
      round(a.z, 3),
      round(r?.alpha ?? Number.NaN, 2),
      round(r?.beta ?? Number.NaN, 2),
      round(r?.gamma ?? Number.NaN, 2),
      round(l?.x ?? Number.NaN, 3),
      round(l?.y ?? Number.NaN, 3),
      round(l?.z ?? Number.NaN, 3),
    );
    live.value.motionSamples += 1;
    for (const step of steps.update(event.timeStamp, magnitude)) {
      rides.step(step.timestamp);
      lifts.step();
      live.value.steps += 1;
      record({ t: round(step.timestamp - t0, 1), type: 'step', lengthMeters: step.lengthMeters });
    }
    if (!l || l.x === null || l.y === null || l.z === null) return;
    const up = upwardAcceleration([l.x, l.y, l.z], [a.x, a.y, a.z]);
    if (up === null) return;
    const lift = lifts.update(event.timeStamp, up);
    if (lift) rides.reset();
    const ride = lift ?? rides.update(event.timeStamp, up);
    if (!ride) return;
    live.value.rides += 1;
    live.value.lastRide = `${ride.kind} ${ride.direction}`;
    record({
      t: now(),
      type: 'ride',
      kind: ride.kind,
      direction: ride.direction,
      startedAt: round(ride.startedAt - t0, 1),
      endedAt: round(ride.endedAt - t0, 1),
      ...(ride.kind === 'elevator' ? { height: round(ride.height, 1) } : {}),
    });
  }

  const onVisibility = () => {
    record({ t: now(), type: 'visibility', visible: document.visibilityState === 'visible' });
    // The screen lock released the wake lock; take it again.
    if (document.visibilityState === 'visible' && session.value) void lockScreen();
  };
  const onOnline = () => record({ t: now(), type: 'online', online: navigator.onLine });

  async function lockScreen() {
    const api = (
      navigator as Navigator & {
        wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
      }
    ).wakeLock;
    if (!api) {
      sensors.value.wakeLock = 'unavailable';
      return;
    }
    try {
      wakeLock = await api.request('screen');
      sensors.value.wakeLock = 'active';
    } catch {
      sensors.value.wakeLock = 'error';
    }
  }

  async function flush() {
    if (!session.value || (!events.length && !motion.length)) return;
    const chunk: Chunk = { sessionId: session.value.id, events, motion, imu };
    events = [];
    motion = [];
    imu = [];
    try {
      await request((await store(CHUNKS, 'readwrite')).add(chunk));
      live.value.savedEvents += chunk.events.length;
    } catch (e) {
      error.value = `Saving failed: ${e instanceof Error ? e.message : String(e)}`;
      // Keep the data in memory for the next attempt.
      events = [...chunk.events, ...events];
      motion = [...chunk.motion, ...motion];
      imu = [...(chunk.imu ?? []), ...imu];
    }
  }

  /**
   * Starts recording. Call from a tap: iOS asks for the motion sensors only then, and the
   * requests must be made before anything else is awaited.
   */
  function start(eventId: string, venueOrigin: { lat: number; lon: number } | null) {
    if (session.value) return;
    const asks = [
      (
        window.DeviceOrientationEvent as unknown as PermissionAsk | undefined
      )?.requestPermission?.(),
      (window.DeviceMotionEvent as unknown as PermissionAsk | undefined)?.requestPermission?.(),
    ];
    t0 = performance.now();
    events = [];
    motion = [];
    imu = [];
    estimator.reset();
    steps.reset();
    rides.reset();
    lifts.reset();
    error.value = null;
    live.value = {
      fixes: 0,
      lastAccuracy: null,
      lastFixAt: null,
      heading: null,
      compassAccuracy: null,
      orientationSamples: 0,
      motionSamples: 0,
      steps: 0,
      lastRide: null,
      rides: 0,
      ownPositions: 0,
      notes: 0,
      savedEvents: 0,
    };
    const info: SessionInfo = {
      id: newSessionId(new Date()),
      startedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      eventId,
      venueOrigin,
    };
    session.value = info;
    record({ t: 0, type: 'start' });

    if ('geolocation' in navigator) {
      sensors.value.location = 'starting';
      watchId = navigator.geolocation.watchPosition(onFix, onFixError, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 30_000,
      });
    } else sensors.value.location = 'unavailable';

    sensors.value.orientation = 'starting';
    sensors.value.motion = 'starting';
    void Promise.all(asks.map((ask) => ask?.catch(() => 'denied' as const))).then(
      ([orientation, motionAnswer]) => {
        if (!session.value) return;
        if (orientation === 'denied') sensors.value.orientation = 'denied';
        else {
          const name =
            'ondeviceorientationabsolute' in window
              ? 'deviceorientationabsolute'
              : 'deviceorientation';
          window.addEventListener(name, onOrientation);
        }
        if (motionAnswer === 'denied') sensors.value.motion = 'denied';
        else window.addEventListener('devicemotion', onMotion);
        record({
          t: now(),
          type: 'sensor',
          sensor: 'orientation',
          status: orientation ?? 'no prompt',
        });
        record({ t: now(), type: 'sensor', sensor: 'motion', status: motionAnswer ?? 'no prompt' });
        // No events at all: this device has no such sensor (or the browser hides it).
        setTimeout(() => {
          for (const name of ['orientation', 'motion'] as const) {
            if (sensors.value[name] === 'starting') sensors.value[name] = 'unavailable';
          }
        }, 3000);
      },
    );

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOnline);
    void lockScreen();
    flushTimer = setInterval(() => void flush(), FLUSH_EVERY_MS);
    void store(SESSIONS, 'readwrite')
      .then((s) => request(s.put(info)))
      .then(refresh)
      .catch((e: unknown) => (error.value = `Saving failed: ${String(e)}`));
  }

  async function stop() {
    if (!session.value) return;
    record({ t: now(), type: 'stop' });
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('devicemotion', onMotion);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOnline);
    clearInterval(flushTimer);
    await wakeLock?.release().catch(() => undefined);
    wakeLock = null;
    await flush();
    session.value = null;
    sensors.value = { location: 'off', orientation: 'off', motion: 'off', wakeLock: 'off' };
    await refresh();
  }

  /** The own position the user set: the ground truth to compare the sensors with. */
  function recordOwn(position: Position) {
    const origin = session.value?.venueOrigin ?? null;
    const geo = origin ? localProjection(origin).toWgs84(position.point) : null;
    live.value.ownPositions += 1;
    record({
      t: now(),
      type: 'own',
      levelId: position.levelId,
      point: [position.point[0], position.point[1]],
      accuracy: position.accuracyMeters,
      source: position.source,
      lat: geo?.lat ?? null,
      lon: geo?.lon ?? null,
    });
  }

  /** What the app does with the steps, which the positions alone do not tell. */
  function recordWalkMode(state: { on: boolean; following: boolean; correction: number }) {
    record({ t: now(), type: 'walk-mode', ...state });
  }

  function note(text: string) {
    if (!session.value || !text.trim()) return;
    live.value.notes += 1;
    record({ t: now(), type: 'note', text: text.trim() });
  }

  async function refresh() {
    const all = (await request((await store(SESSIONS, 'readonly')).getAll())) as SessionInfo[];
    saved.value = all.sort((a, b) => b.id.localeCompare(a.id));
  }

  async function exportJson(id: string): Promise<string> {
    const info = saved.value.find((s) => s.id === id);
    if (!info) throw new Error('no such recording');
    if (session.value?.id === id) await flush();
    const chunks = (await request((await store(CHUNKS, 'readonly')).getAll())) as Chunk[];
    return JSON.stringify(assemble(info, chunks));
  }

  /** To the development machine that serves the app (`.cache/field-logs/`). */
  async function send(id: string): Promise<string> {
    const response = await fetch(`/__field-log?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await exportJson(id),
    });
    if (!response.ok) throw new Error(`the Mac answered ${response.status}`);
    return ((await response.json()) as { saved: string }).saved;
  }

  /** As a file: the share sheet (AirDrop, Files) where there is one, else a download. */
  async function share(id: string) {
    const file = new File([await exportJson(id)], `field-log-${id}.json`, {
      type: 'application/json',
    });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    const url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function remove(id: string) {
    if (session.value?.id === id) return;
    const chunks = await store(CHUNKS, 'readwrite');
    const [keys, values] = await Promise.all([
      request(chunks.getAllKeys()),
      request(chunks.getAll() as IDBRequest<Chunk[]>),
    ]);
    const done = new Promise((resolve) => (chunks.transaction.oncomplete = resolve));
    keys.forEach((key, i) => {
      if (values[i]?.sessionId === id) chunks.delete(key);
    });
    await done;
    await request((await store(SESSIONS, 'readwrite')).delete(id));
    await refresh();
  }

  void refresh().catch(() => undefined);

  return {
    recording: computed(() => session.value !== null),
    session: computed(() => session.value),
    sensors: computed(() => sensors.value),
    live: computed(() => live.value),
    saved: computed(() => saved.value),
    error: computed(() => error.value),
    elapsed: () => (session.value ? performance.now() - t0 : 0),
    start,
    stop,
    recordOwn,
    recordWalkMode,
    note,
    send,
    share,
    remove,
  };
}

let shared: ReturnType<typeof createRecorder> | null = null;

/** One recorder for the page: it keeps running while its panel is closed. */
export function useFieldRecorder() {
  shared ??= createRecorder();
  return shared;
}
