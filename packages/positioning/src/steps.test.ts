import { describe, expect, it } from 'vitest';
import { StepDetector, type Step } from './steps.ts';

const G = 9.81;
const RATE_MS = 20; // 50 Hz, like phones deliver devicemotion

/** Feeds `seconds` of a signal `f(t)` (t in seconds) and collects the steps. */
function run(detector: StepDetector, seconds: number, f: (t: number) => number, start = 0) {
  const steps: Step[] = [];
  for (let ms = 0; ms <= seconds * 1000; ms += RATE_MS) {
    steps.push(...detector.update(start + ms, f(ms / 1000)));
  }
  return steps;
}

/** Walking at `hz` steps per second with a swing of ± `amplitude` m/s², plus a little noise. */
const walk =
  (hz: number, amplitude: number) =>
  (t: number): number =>
    G + amplitude * Math.sin(2 * Math.PI * hz * t) + 0.15 * Math.sin(2 * Math.PI * 13 * t);

describe('StepDetector', () => {
  it('counts the steps of an ordinary walk, with plausible step lengths', () => {
    const steps = run(new StepDetector(), 10, walk(1.8, 3));
    // 18 steps in 10 s; the first one or two are lost while the filters settle.
    expect(steps.length).toBeGreaterThanOrEqual(15);
    expect(steps.length).toBeLessThanOrEqual(18);
    for (const step of steps) {
      expect(step.lengthMeters).toBeGreaterThan(0.55);
      expect(step.lengthMeters).toBeLessThan(0.85);
    }
  });

  it('ignores standing still, small tremors and a single jolt', () => {
    expect(run(new StepDetector(), 5, () => G)).toEqual([]);
    expect(run(new StepDetector(), 5, walk(2, 0.4))).toEqual([]);
    const jolt = (t: number) => (t > 2 && t < 2.15 ? G + 6 : G);
    expect(run(new StepDetector(), 5, jolt)).toEqual([]);
  });

  it('does not count fast vibration (for example in a vehicle) as steps', () => {
    expect(run(new StepDetector(), 5, walk(8, 3)).length).toBeLessThan(5);
  });

  it('starts over after a gap in the samples', () => {
    const detector = new StepDetector();
    run(detector, 3, walk(1.8, 3));
    // Background for a minute: the first step afterwards is not reported on its own.
    expect(run(detector, 0.5, walk(1.8, 3), 63_000)).toEqual([]);
    expect(run(detector, 1, walk(1.8, 3), 63_520).length).toBeGreaterThanOrEqual(2);
  });
});
