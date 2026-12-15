/**
 * The app's notion of "now". Live mode follows the device clock; simulated mode lets
 * developers (and the 39C3 fixture) pick any moment of the event (SPEC.md §6, "Simulation").
 */
export function useEventClock() {
  const now = ref(Date.now());
  const live = ref(true);
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };

  function goLive() {
    live.value = true;
    now.value = Date.now();
    stop();
    // Statuses change at most every few minutes; no need for second precision.
    timer = setInterval(() => (now.value = Date.now()), 15_000);
  }

  function simulate(at: number) {
    stop();
    live.value = false;
    now.value = at;
  }

  onBeforeUnmount(stop);

  return { now: readonly(now), live: readonly(live), goLive, simulate };
}
