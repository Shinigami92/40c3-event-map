import { StepDetector, type Step } from '@event-map/positioning';

/*
 * Counts the user's steps from the accelerometer (`devicemotion`), for moving the own marker
 * while walking. Only runs while the follow view is on; the samples are only used for step
 * detection and are never stored or sent.
 *
 * iOS asks for permission, and only from a tap: call `start()` directly in a click handler.
 */

export type StepTrackingStatus = 'off' | 'starting' | 'active' | 'denied' | 'unavailable';

interface MotionEventConstructor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

const NO_SENSOR_TIMEOUT_MS = 2000;

export function useStepTracking(onStep: (step: Step) => void) {
  const status = ref<StepTrackingStatus>('off');
  const detector = new StepDetector();
  let listening = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function onMotion(event: DeviceMotionEvent) {
    const a = event.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    if (status.value === 'starting') {
      status.value = 'active';
      clearTimeout(timeout);
    }
    for (const step of detector.update(event.timeStamp, Math.hypot(a.x, a.y, a.z))) onStep(step);
  }

  function listen() {
    listening = true;
    window.addEventListener('devicemotion', onMotion);
    timeout = setTimeout(() => {
      if (status.value === 'starting') status.value = 'unavailable';
    }, NO_SENSOR_TIMEOUT_MS);
  }

  /** Starts step counting. Call from a tap (iOS asks for permission). */
  function start() {
    if (status.value === 'starting' || status.value === 'active') return;
    if (typeof window.DeviceMotionEvent === 'undefined' || !window.isSecureContext) {
      status.value = 'unavailable';
      return;
    }
    status.value = 'starting';
    detector.reset();
    const request = (window.DeviceMotionEvent as unknown as MotionEventConstructor)
      .requestPermission;
    if (typeof request !== 'function') {
      listen();
      return;
    }
    request()
      .then((answer) => {
        if (status.value !== 'starting') return;
        if (answer === 'granted') listen();
        else status.value = 'denied';
      })
      .catch(() => {
        if (status.value === 'starting') status.value = 'denied';
      });
  }

  function stop() {
    if (listening) window.removeEventListener('devicemotion', onMotion);
    listening = false;
    clearTimeout(timeout);
    status.value = 'off';
  }

  onBeforeUnmount(stop);
  return { status: computed(() => status.value), start, stop };
}
