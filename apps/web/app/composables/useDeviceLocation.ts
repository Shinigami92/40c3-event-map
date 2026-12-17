import { locationFix, type LocationFix } from '@event-map/positioning';
import {
  distanceToPolygon,
  localProjection,
  type Point2D,
  type VenueModel,
} from '@event-map/venue-model';
import { useDocumentVisibility, useGeolocation } from '@vueuse/core';

export type LocationFailure = 'unavailable' | 'denied' | 'timeout';
export type LocateResult = LocationFix | { ok: false; reason: LocationFailure };

type Reading = { point: Point2D; accuracy: number } | { error: LocationFailure };

/*
 * The first reading is often a rough one (±20 m outdoors in a field test, the satellites not
 * yet in use); outdoors it settled to ±4 m within 10 s and ±2 m within 30 s.
 */
/** Stop waiting for a better reading once one is this precise (metres). */
const GOOD_ENOUGH = 10;
/** After the first reading, wait this long for a more precise one (ms). */
const IMPROVE_FOR = 15_000;
/** Give up when there is no reading at all after this long (ms). */
const GIVE_UP_AFTER = 20_000;

/**
 * The device's location (satellites, Wi-Fi, cell towers), turned into venue coordinates on
 * the device. Coordinates are not stored or sent; only the resulting own position is kept,
 * like a position set by hand.
 *
 * - `locate()` takes one reading, when the user asks for it.
 * - `startTracking(onReading)` keeps reading while the page is visible, until
 *   `stopTracking()`. The browser stops delivering readings in the background anyway.
 *
 * Needs a venue model with a geographic origin (the OSM outline model); the c3nav model has
 * none. Indoors the reading is often off by tens of metres: `locationFix` refuses imprecise
 * readings and readings away from the venue.
 */
export function useDeviceLocation(model: () => VenueModel | null) {
  const geo = useGeolocation({
    immediate: false,
    enableHighAccuracy: true,
    // A remembered reading may be from somewhere else in the venue.
    maximumAge: 0,
    timeout: GIVE_UP_AFTER,
  });
  const visibility = useDocumentVisibility();
  const locating = ref(false);
  /** While locating: the accuracy of the best reading so far (metres), to show progress. */
  const bestAccuracy = ref<number | null>(null);
  const tracking = ref(false);
  let onTrack: ((result: LocateResult) => void) | null = null;
  let onLocate: ((reading: Reading) => void) | null = null;

  const origin = computed(() => {
    const source = model()?.source;
    return source?.kind === 'osm' ? source.origin : null;
  });
  const available = computed(() => geo.isSupported.value && origin.value !== null);

  function toVenue(): { point: Point2D; accuracy: number } | null {
    const o = origin.value;
    const { latitude, longitude, accuracy } = geo.coords.value;
    if (!o || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return { point: localProjection(o).toLocal(latitude, longitude), accuracy };
  }

  function distanceToVenue(point: Point2D): number {
    const floors = model()?.floors ?? [];
    return floors.reduce((min, f) => Math.min(min, distanceToPolygon(point, f.polygon)), Infinity);
  }

  const fixOf = (reading: { point: Point2D; accuracy: number }) =>
    locationFix(reading.point, reading.accuracy, distanceToVenue(reading.point));

  watch([geo.locatedAt, geo.error], ([at, error], [previousAt]) => {
    if (error) {
      const reason: LocationFailure =
        error.code === error.PERMISSION_DENIED
          ? 'denied'
          : error.code === error.TIMEOUT
            ? 'timeout'
            : 'unavailable';
      onLocate?.({ error: reason });
      if (tracking.value) onTrack?.({ ok: false, reason });
      if (reason === 'denied') stopTracking();
      return;
    }
    if (at === null || at === previousAt) return;
    const reading = toVenue();
    if (!reading) return;
    onLocate?.(reading);
    if (tracking.value) onTrack?.(fixOf(reading));
  });

  // The location service runs only while something needs it, and never in the background.
  const running = computed(
    () => locating.value || (tracking.value && visibility.value === 'visible'),
  );
  watch(running, (on) => {
    if (on) {
      geo.error.value = null;
      geo.resume();
    } else {
      geo.pause();
    }
  });
  onBeforeUnmount(() => geo.pause());

  /** Reads the location once: the most precise reading within a few seconds. */
  async function locate(): Promise<LocateResult> {
    if (!available.value || locating.value) return { ok: false, reason: 'unavailable' };
    locating.value = true;
    try {
      return await new Promise<LocateResult>((resolve) => {
        let best: { point: Point2D; accuracy: number } | null = null;
        let improveTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: LocateResult) => {
          clearTimeout(improveTimer);
          clearTimeout(giveUp);
          onLocate = null;
          resolve(result);
        };
        const fromBest = (): LocateResult =>
          best ? fixOf(best) : { ok: false, reason: 'timeout' };
        const giveUp = setTimeout(() => finish(fromBest()), GIVE_UP_AFTER + 2_000);
        onLocate = (reading) => {
          // A reading before an error still counts.
          if ('error' in reading)
            return finish(best ? fromBest() : { ok: false, reason: reading.error });
          if (!best || reading.accuracy < best.accuracy) best = reading;
          bestAccuracy.value = Math.round(best.accuracy);
          if (best.accuracy <= GOOD_ENOUGH) return finish(fromBest());
          improveTimer ??= setTimeout(() => finish(fromBest()), IMPROVE_FOR);
        };
      });
    } finally {
      locating.value = false;
      bestAccuracy.value = null;
    }
  }

  /** Keeps reading the location; `onReading` gets every reading, checked by `locationFix`. */
  function startTracking(onReading: (result: LocateResult) => void) {
    if (!available.value) return;
    onTrack = onReading;
    tracking.value = true;
  }

  function stopTracking() {
    tracking.value = false;
    onTrack = null;
  }

  return {
    available,
    locating: readonly(locating),
    bestAccuracy: readonly(bestAccuracy),
    tracking: readonly(tracking),
    locate,
    startTracking,
    stopTracking,
  };
}
