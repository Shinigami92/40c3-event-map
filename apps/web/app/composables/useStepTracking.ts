import {
  LiftDetector,
  RideDetector,
  StepDetector,
  upwardAcceleration,
  type LiftRide,
  type Ride,
  type Step,
} from '@event-map/positioning';

/*
 * Counts the user's steps from the accelerometer (`devicemotion`), for moving the own marker
 * while walking, and notices rides on escalators and in elevators. Runs in walk mode and up to
 * `SENSOR_LINGER_MS` longer (see there); the samples are only used for this and are never
 * stored or sent.
 *
 * iOS asks for permission, and only from a tap: call `start()` directly in a click handler.
 */

export type StepTrackingStatus = 'off' | 'starting' | 'active' | 'denied' | 'unavailable';

interface MotionEventConstructor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

const NO_SENSOR_TIMEOUT_MS = 2000;

export function useStepTracking(
  onStep: (step: Step) => void,
  onRide: (ride: Ride | LiftRide) => void,
) {
  const status = ref<StepTrackingStatus>('off');
  const detector = new StepDetector();
  const rides = new RideDetector();
  const lifts = new LiftDetector();
  let listening = false;
  let lingering: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function onMotion(event: DeviceMotionEvent) {
    const a = event.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    if (status.value === 'starting') {
      status.value = 'active';
      clearTimeout(timeout);
    }
    const on = status.value === 'active';
    for (const step of detector.update(event.timeStamp, Math.hypot(a.x, a.y, a.z))) {
      rides.step(step.timestamp);
      lifts.step();
      if (on) onStep(step);
    }
    const l = event.acceleration;
    if (!l || l.x === null || l.y === null || l.z === null) return;
    const up = upwardAcceleration([l.x, l.y, l.z], [a.x, a.y, a.z]);
    if (up === null) return;
    const lift = lifts.update(event.timeStamp, up);
    // Getting in and out of an elevator that leaves at once would look like an escalator.
    if (lift) rides.reset();
    const ride = lift ?? rides.update(event.timeStamp, up);
    if (ride && on) onRide(ride);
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
    if (lingering !== undefined) {
      clearTimeout(lingering);
      lingering = undefined;
      return; // still listening: the next sample makes it active
    }
    detector.reset();
    rides.reset();
    lifts.reset();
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

  function unlisten() {
    if (listening) window.removeEventListener('devicemotion', onMotion);
    listening = false;
    clearTimeout(lingering);
    lingering = undefined;
  }

  function stop() {
    if (status.value === 'active') lingering = setTimeout(unlisten, SENSOR_LINGER_MS);
    else if (lingering === undefined) unlisten();
    clearTimeout(timeout);
    status.value = 'off';
  }

  onBeforeUnmount(() => {
    stop();
    unlisten();
  });
  return { status: computed(() => status.value), start, stop };
}
