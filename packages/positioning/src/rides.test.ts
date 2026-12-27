import { describe, expect, it } from 'vitest';
import { RideDetector, upwardAcceleration, type Ride } from './rides.ts';

const RATE_MS = 1000 / 60;

/** One stretch of a walk: walking or standing, on something that moves up at `speed` (m/s). */
interface Part {
  seconds: number;
  walking?: boolean;
  speed?: number;
}

/**
 * Plays the parts: 1.8 steps a second while walking (the body goes up and down, but stays on
 * its floor on average), a hand that is never quite still, and a sensor whose zero is `bias`
 * off. The vertical speed changes over about a second.
 */
function play(parts: Part[], { bias = -0.04, detector = new RideDetector() } = {}): Ride[] {
  const rides: Ride[] = [];
  let t = 0;
  let carried = 0;
  let swing = 0;
  let last = 0;
  let nextStep = 0;
  const dt = RATE_MS / 1000;
  for (const part of parts) {
    const end = t + part.seconds * 1000;
    for (; t < end; t += RATE_MS) {
      const s = t / 1000;
      carried += Math.max(-0.3 * dt, Math.min(0.3 * dt, (part.speed ?? 0) - carried));
      swing += ((part.walking ? 0.22 : 0) - swing) * (dt / 0.2);
      const speed =
        carried + swing * Math.sin(2 * Math.PI * 1.8 * s) + 0.006 * Math.sin(2 * Math.PI * 5.3 * s);
      const up = (speed - last) / dt + bias;
      last = speed;
      if (part.walking && t >= nextStep) {
        detector.step(t);
        nextStep = t + 1000 / 1.8;
      }
      const ride = detector.update(t, up);
      if (ride) rides.push(ride);
    }
  }
  return rides;
}

const walk = (seconds: number): Part => ({ seconds, walking: true });
const stand = (seconds: number, speed = 0): Part => ({ seconds, speed });

describe('RideDetector', () => {
  it('finds rides up and down, with when they began and ended', () => {
    const rides = play([walk(30), stand(30, 0.25), walk(30), stand(30, -0.25), walk(10)]);
    expect(rides.map((ride) => ride.direction)).toEqual(['up', 'down']);
    expect(Math.abs(rides[0]!.startedAt - 30_000)).toBeLessThan(1500);
    expect(Math.abs(rides[0]!.endedAt - 60_000)).toBeLessThan(1500);
  });

  it('does not take standing around for a ride', () => {
    expect(play([walk(30), stand(30), walk(20), stand(90), walk(20)])).toEqual([]);
    expect(play([stand(120)])).toEqual([]);
  });

  it('needs both ends: getting on alone is no ride', () => {
    expect(play([walk(30), stand(30, 0.25), stand(30, 0.25)])).toEqual([]);
    // Too long for an escalator.
    expect(play([walk(30), stand(150, 0.25), walk(10)])).toEqual([]);
  });

  it('starts over after a pause in the background', () => {
    const detector = new RideDetector();
    play([walk(30), stand(20, 0.25)], { detector });
    expect(detector.update(200_000, 0)).toBeNull();
    for (let t = 200_000; t < 230_000; t += RATE_MS) {
      if (t > 215_000 && t % 550 < RATE_MS) detector.step(t);
      expect(detector.update(t, 0)).toBeNull();
    }
  });
});

describe('upwardAcceleration', () => {
  it('has the same sign for both conventions of `devicemotion`', () => {
    // Accelerating upward at 1 m/s², phone flat on its back.
    expect(upwardAcceleration([0, 0, 1], [0, 0, 10.81])).toBeCloseTo(1); // specification
    expect(upwardAcceleration([0, 0, -1], [0, 0, -10.81])).toBeCloseTo(1); // iOS
    // Upright, and moving sideways only.
    expect(upwardAcceleration([0, 1, 0], [0, 10.81, 0])).toBeCloseTo(1);
    expect(upwardAcceleration([2, 0, 0], [2, 9.81, 0])).toBeCloseTo(0);
    expect(upwardAcceleration([0, 0, 0], [0, 0, 0])).toBeNull();
  });
});
