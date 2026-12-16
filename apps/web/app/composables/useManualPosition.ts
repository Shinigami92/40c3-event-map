import { ManualPositionProvider, type Position } from '@event-map/positioning';
import type { Point2D } from '@event-map/venue-model';

/**
 * The user's own, manually set position. Kept in memory and in `sessionStorage` (current
 * value only, never a history), so a reload of the same tab keeps it; closing the tab
 * forgets it. Nothing here is sent anywhere.
 */
export function useManualPosition() {
  const provider = new ManualPositionProvider({ storage: safeSessionStorage() });
  const position = shallowRef<Position | null>(null);
  const unsubscribe = provider.onPositionUpdate((p) => (position.value = p));

  onMounted(() => void provider.start());
  onBeforeUnmount(() => {
    unsubscribe();
    void provider.stop();
  });

  return {
    /** Read-only view; change it through the methods below. */
    position: computed(() => position.value),
    set: (
      levelId: string,
      point: Point2D,
      accuracyMeters?: number,
      source?: 'manual' | 'location',
    ) => provider.set(levelId, point, accuracyMeters, source),
    /** Moves the position after walking (dead reckoning). */
    walk: (point: Point2D, accuracyMeters: number) => provider.walk(point, accuracyMeters),
    setAccuracy: (meters: number) => provider.setAccuracy(meters),
    confirm: () => provider.confirm(),
    clear: () => provider.clear(),
  };
}

function safeSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined; // Blocked (for example by privacy settings): keep it in memory only.
  }
}

/** A clock in real time (not the simulated event clock), for "set 5 min ago". */
export function useRealTime(intervalMs = 30_000) {
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(() => (now.value = Date.now()), intervalMs)));
  onBeforeUnmount(() => clearInterval(timer));
  return readonly(now);
}
