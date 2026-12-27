import { describe, expect, it } from 'vitest';
import { LiftDetector, type LiftRide } from './lifts.ts';

const RATE_MS = 1000 / 60;

/** Seconds of standing or walking, with the car changing its speed by `push` (m/s²). */
interface Part {
  seconds: number;
  walking?: boolean;
  push?: number;
}

/** Plays the parts with a hand that is never quite still and a zero that is `bias` off. */
function play(parts: Part[], { bias = 0.04, detector = new LiftDetector() } = {}): LiftRide[] {
  const rides: LiftRide[] = [];
  let t = 0;
  let nextStep = 0;
  for (const { seconds, walking = false, push = 0 } of parts) {
    const end = t + seconds * 1000;
    for (; t < end; t += RATE_MS) {
      const s = t / 1000;
      const sway = 0.15 * Math.sin(2 * Math.PI * 3.1 * s) + 0.04 * Math.sin(2 * Math.PI * 0.3 * s);
      const gait = walking ? 3 * Math.sin(2 * Math.PI * 1.8 * s) : 0;
      if (walking && t >= nextStep) {
        detector.step();
        nextStep = t + 1000 / 1.8;
      }
      const ride = detector.update(t, push + sway + gait + bias);
      if (ride) rides.push(ride);
    }
  }
  return rides;
}

const walk = (seconds: number): Part => ({ seconds, walking: true });
const stand = (seconds: number): Part => ({ seconds });
/** Speeds up to `speed` in 2 s, goes on for `cruise` seconds and slows down again. */
const ride = (speed: number, cruise: number): Part[] => [
  { seconds: 2, push: speed / 2 },
  { seconds: cruise },
  { seconds: 2, push: -speed / 2 },
];

describe('LiftDetector', () => {
  it('finds rides up and down, with their height', () => {
    const rides = play([
      walk(20),
      stand(8),
      ...ride(1.2, 1),
      stand(5),
      walk(20),
      stand(6),
      ...ride(-1.2, 6),
      stand(5),
      walk(5),
    ]);
    expect(rides.map((r) => r.direction)).toEqual(['up', 'down']);
    expect(Math.abs(rides[0]!.height - 3.6)).toBeLessThan(0.8);
    expect(Math.abs(rides[1]!.height - 9.6)).toBeLessThan(1.5);
    expect(Math.abs(rides[0]!.startedAt - 28_000)).toBeLessThan(1000);
    expect(Math.abs(rides[0]!.endedAt - 33_000)).toBeLessThan(1500);
  });

  it('finds each part of a ride that stops on the way', () => {
    const rides = play([stand(10), ...ride(1.2, 1), stand(8), ...ride(1.2, 1), stand(5)]);
    expect(rides.map((r) => r.direction)).toEqual(['up', 'up']);
  });

  it('leaves escalators to the other detector', () => {
    expect(play([walk(20), stand(6), ...ride(0.25, 30), stand(5), walk(5)])).toEqual([]);
  });

  it('does not take standing, walking or a lowered phone for a ride', () => {
    expect(play([stand(120)])).toEqual([]);
    expect(play([walk(60), stand(20), walk(60)])).toEqual([]);
    // From the ear to the hip, or sitting down: over in a second, and less than a floor.
    const lowered = [
      { seconds: 0.5, push: -1.5 },
      { seconds: 0.5, push: 1.5 },
    ];
    expect(play([stand(10), ...lowered, stand(10)])).toEqual([]);
  });

  it('starts over when the user walks, and after a pause in the background', () => {
    expect(play([stand(10), { seconds: 2, push: 0.6 }, walk(3), stand(10)])).toEqual([]);
    const detector = new LiftDetector();
    play([stand(10), { seconds: 2, push: 0.6 }], { detector });
    for (let t = 60_000; t < 70_000; t += RATE_MS) expect(detector.update(t, 0)).toBeNull();
  });
});
