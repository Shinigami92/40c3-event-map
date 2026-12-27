import { HeadingEstimator, type OrientationSample } from '@event-map/positioning';

/*
 * The compass heading of this device (degrees clockwise from magnetic north), from the
 * orientation sensors. Only kept in memory while the follow view is on and up to
 * `SENSOR_LINGER_MS` longer; never stored or sent.
 *
 * iOS asks for permission, and only from a tap: call `start()` directly in a click handler.
 * Browsers expose the sensors only on HTTPS (or localhost).
 */

export type HeadingStatus = 'off' | 'starting' | 'active' | 'denied' | 'unavailable';

interface IosOrientationEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}
interface OrientationEventConstructor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

/**
 * How long the sensors go on after the follow view is closed. Setting the position closes it
 * for a moment, and starting over then costs the direction: the gyroscope has kept it for
 * minutes, while next to steel a fresh start takes over whatever the compass says. Replaying a
 * walk through the halls, 59 of 317 fresh starts were more than 20° off for the next half
 * minute; one of them moved the own marker 21 m away from the user.
 */
export const SENSOR_LINGER_MS = 120_000;

/** Without any sensor event within this time, the device has no usable compass. */
const NO_SENSOR_TIMEOUT_MS = 2000;

function screenAngle(): number {
  const angle = window.screen?.orientation?.angle;
  return typeof angle === 'number' ? angle : 0;
}

/** `onFresh`: the heading starts over from the compass, not from where it was before. */
export function useDeviceHeading(onFresh: () => void) {
  const heading = shallowRef<number | null>(null);
  const status = ref<HeadingStatus>('off');
  const estimator = new HeadingEstimator();
  let eventName: 'deviceorientationabsolute' | 'deviceorientation' | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let lingering: ReturnType<typeof setTimeout> | undefined;

  function onOrientation(event: Event) {
    const e = event as IosOrientationEvent;
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    const sample: OrientationSample = {
      alpha: e.alpha,
      beta: e.beta,
      gamma: e.gamma,
      absolute: event.type === 'deviceorientationabsolute' || e.absolute,
      webkitCompassHeading: e.webkitCompassHeading ?? null,
      webkitCompassAccuracy: e.webkitCompassAccuracy ?? null,
    };
    const value = estimator.update(sample, screenAngle(), event.timeStamp);
    if (value === null || status.value === 'off') return;
    heading.value = value;
    if (status.value !== 'active') {
      status.value = 'active';
      clearTimeout(timeout);
    }
  }

  function listen() {
    eventName =
      'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    window.addEventListener(eventName, onOrientation);
    timeout = setTimeout(() => {
      if (status.value === 'starting') status.value = 'unavailable';
    }, NO_SENSOR_TIMEOUT_MS);
  }

  /** Starts the compass. Call from a tap (iOS asks for permission). */
  function start() {
    if (status.value === 'starting' || status.value === 'active') return;
    if (typeof window.DeviceOrientationEvent === 'undefined' || !window.isSecureContext) {
      status.value = 'unavailable';
      return;
    }
    status.value = 'starting';
    if (lingering !== undefined) {
      clearTimeout(lingering);
      lingering = undefined;
      return; // still listening: the next event makes it active
    }
    estimator.reset();
    onFresh();
    const request = (window.DeviceOrientationEvent as unknown as OrientationEventConstructor)
      .requestPermission;
    if (typeof request !== 'function') {
      listen();
      return;
    }
    request()
      .then((answer) => {
        if (status.value !== 'starting') return; // stopped meanwhile
        if (answer === 'granted') listen();
        else status.value = 'denied';
      })
      .catch(() => {
        if (status.value === 'starting') status.value = 'denied';
      });
  }

  function unlisten() {
    if (eventName) window.removeEventListener(eventName, onOrientation);
    eventName = null;
    clearTimeout(lingering);
    lingering = undefined;
  }

  function stop() {
    if (status.value === 'active') lingering = setTimeout(unlisten, SENSOR_LINGER_MS);
    else if (lingering === undefined) unlisten();
    clearTimeout(timeout);
    heading.value = null;
    status.value = 'off';
  }

  onBeforeUnmount(() => {
    stop();
    unlisten();
  });
  return {
    heading: computed(() => heading.value),
    status: computed(() => status.value),
    start,
    stop,
  };
}
