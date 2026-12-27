import { HeadingCorrection } from '@event-map/positioning';
import { useIntervalFn } from '@vueuse/core';

/*
 * The user's own correction of the compass: degrees they turned the follow view by dragging
 * sideways. In memory only, and it fades out after a while (`HeadingCorrection`).
 */
export function useCompassCorrection(venueId: () => string | undefined) {
  const correction = new HeadingCorrection();
  const degrees = ref(0);
  const refresh = () => {
    degrees.value = correction.at(performance.now());
    if (degrees.value === 0) pause();
  };
  const { pause, resume } = useIntervalFn(refresh, 1_000, { immediate: false });

  function turn(by: number) {
    correction.turn(by, performance.now());
    refresh();
    if (degrees.value !== 0) resume();
  }
  function reset() {
    correction.reset();
    refresh();
  }

  // Until 2026-12-27 it was kept on the device, where one slip of a finger stayed for good.
  watch(
    venueId,
    (id) => {
      try {
        if (id) window.localStorage.removeItem(`event-map:compass-correction:${id}`);
      } catch {
        // Storage unavailable: nothing was kept either.
      }
    },
    { immediate: true },
  );

  return { degrees: readonly(degrees), turn, reset };
}
