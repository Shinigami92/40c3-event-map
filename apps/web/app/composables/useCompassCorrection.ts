/*
 * A per-venue correction between the compass and the map: magnetic declination, a venue map
 * that is not drawn north-up, and the user's own fine-tuning (dragging sideways in the follow
 * view). Degrees, added to the compass heading. Kept on this device (`localStorage`); it says
 * nothing about where the user is.
 */
export function useCompassCorrection(venueId: () => string | undefined) {
  const key = () => `event-map:compass-correction:${venueId() ?? 'none'}`;
  const correction = ref(0);

  const load = () => {
    try {
      const value = Number(window.localStorage.getItem(key()));
      correction.value = Number.isFinite(value) ? value : 0;
    } catch {
      correction.value = 0;
    }
  };
  watch(venueId, load, { immediate: true });

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  watch(correction, (value) => {
    // Dragging changes it many times a second: write once the user stops.
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        window.localStorage.setItem(key(), String(Math.round(value * 10) / 10));
      } catch {
        // Storage unavailable: the correction lasts this visit.
      }
    }, 500);
  });

  return correction;
}
