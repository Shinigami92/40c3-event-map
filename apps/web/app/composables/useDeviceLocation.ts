import { locationFix, type LocationFix } from '@event-map/positioning';
import {
  distanceToPolygon,
  localProjection,
  type Point2D,
  type VenueModel,
} from '@event-map/venue-model';
import { useGeolocation } from '@vueuse/core';

export type LocateResult =
  LocationFix | { ok: false; reason: 'unavailable' | 'denied' | 'timeout' };

/** Stop waiting for a better reading once one is this precise (metres). */
const GOOD_ENOUGH = 20;
/** After the first reading, wait this long for a more precise one (ms). */
const IMPROVE_FOR = 6_000;
/** Give up when there is no reading at all after this long (ms). */
const GIVE_UP_AFTER = 20_000;

/**
 * The device's location (satellites, Wi-Fi, cell towers), taken once when the user asks for
 * it and turned into venue coordinates on the device. The coordinates are not stored or
 * sent; only the resulting own position is kept, like a position set by hand.
 *
 * Needs a venue model with a geographic origin (the OSM outline model); the c3nav model has
 * none. Indoors the reading is often off by tens of metres: `locationFix` refuses imprecise
 * readings and readings away from the venue.
 */
export function useDeviceLocation(model: () => VenueModel | null) {
  const geo = useGeolocation({
    immediate: false,
    enableHighAccuracy: true,
    maximumAge: 10_000,
    timeout: GIVE_UP_AFTER,
  });
  const locating = ref(false);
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

  /** Reads the location: the most precise reading within a few seconds. */
  async function locate(): Promise<LocateResult> {
    if (!available.value || locating.value) return { ok: false, reason: 'unavailable' };
    locating.value = true;
    const startedAt = geo.locatedAt.value;
    let best: { point: Point2D; accuracy: number } | null = null;
    try {
      return await new Promise<LocateResult>((resolve) => {
        let improveTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: LocateResult) => {
          clearTimeout(improveTimer);
          clearTimeout(giveUp);
          stopWatching();
          resolve(result);
        };
        const fromBest = (): LocateResult =>
          best
            ? locationFix(best.point, best.accuracy, distanceToVenue(best.point))
            : { ok: false, reason: 'timeout' };
        const giveUp = setTimeout(() => finish(fromBest()), GIVE_UP_AFTER + 2_000);
        const stopWatching = watch(
          [() => geo.locatedAt.value, () => geo.error.value],
          ([at, error]) => {
            if (error) {
              // A reading before the error still counts.
              if (best) return finish(fromBest());
              const reason =
                error.code === error.PERMISSION_DENIED
                  ? 'denied'
                  : error.code === error.TIMEOUT
                    ? 'timeout'
                    : 'unavailable';
              return finish({ ok: false, reason });
            }
            if (at === null || at === startedAt) return;
            const reading = toVenue();
            if (!reading) return;
            if (!best || reading.accuracy < best.accuracy) best = reading;
            if (best.accuracy <= GOOD_ENOUGH) return finish(fromBest());
            improveTimer ??= setTimeout(() => finish(fromBest()), IMPROVE_FOR);
          },
        );
        geo.error.value = null;
        geo.resume();
      });
    } finally {
      geo.pause();
      locating.value = false;
    }
  }

  return { available, locating: readonly(locating), locate };
}
