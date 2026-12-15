/*
 * Step detection from the accelerometer, for pedestrian dead reckoning (SPEC.md §7). Input is
 * the magnitude of the acceleration including gravity (m/s²), so it works however the phone
 * is held. Walking makes it swing around 9.81 about twice a second; each swing is a step.
 *
 * - The signal is smoothed (about 3 Hz) and the slowly moving gravity baseline removed.
 * - A step is a peak above `peakThreshold` followed by a fall below zero, at least
 *   `minStepIntervalMs` after the previous one.
 * - Single jolts are not steps: the first step is only reported once a second one follows
 *   within `maxStepIntervalMs`.
 * - Step length follows Weinberg: K · (max − min)^¼ of the swing, clamped to a sane range.
 */

export interface StepDetectorOptions {
  peakThreshold?: number;
  minStepIntervalMs?: number;
  maxStepIntervalMs?: number;
  /** Weinberg constant; 0.45 gives about 0.7 m for an ordinary walk. */
  weinbergK?: number;
  minStepMeters?: number;
  maxStepMeters?: number;
}

export interface Step {
  /** When the step was detected (ms, the clock of the samples). */
  timestamp: number;
  lengthMeters: number;
}

const DEFAULTS: Required<StepDetectorOptions> = {
  peakThreshold: 1,
  minStepIntervalMs: 280,
  maxStepIntervalMs: 2000,
  weinbergK: 0.45,
  minStepMeters: 0.35,
  maxStepMeters: 1,
};

/** Time constants of the smoothing and of the gravity baseline (seconds). */
const SMOOTHING = 1 / (2 * Math.PI * 3);
const BASELINE = 1;

export class StepDetector {
  readonly #o: Required<StepDetectorOptions>;
  #lastTime: number | null = null;
  #smoothed = 9.81;
  #baseline = 9.81;
  #inPeak = false;
  #max = -Infinity;
  #min = Infinity;
  #lastStep: number | null = null;
  #pending: Step | null = null;

  constructor(options: StepDetectorOptions = {}) {
    this.#o = { ...DEFAULTS, ...options };
  }

  /** Feeds one accelerometer sample; returns the steps it completes (usually none). */
  update(timestamp: number, magnitude: number): Step[] {
    if (!Number.isFinite(magnitude)) return [];
    if (this.#lastTime === null || timestamp - this.#lastTime > 1000) {
      // First sample, or a long gap (the page was in the background): start over.
      this.#lastTime = timestamp;
      this.#smoothed = this.#baseline = magnitude;
      this.#resetSwing();
      this.#pending = null;
      this.#lastStep = null;
      return [];
    }
    const dt = Math.max(0, (timestamp - this.#lastTime) / 1000);
    this.#lastTime = timestamp;
    this.#smoothed += (magnitude - this.#smoothed) * (dt / (SMOOTHING + dt));
    this.#baseline += (this.#smoothed - this.#baseline) * (dt / (BASELINE + dt));
    const signal = this.#smoothed - this.#baseline;
    this.#max = Math.max(this.#max, signal);
    this.#min = Math.min(this.#min, signal);

    if (!this.#inPeak) {
      if (signal > this.#o.peakThreshold) this.#inPeak = true;
      return [];
    }
    if (signal > 0) return [];
    this.#inPeak = false;
    if (this.#lastStep !== null && timestamp - this.#lastStep < this.#o.minStepIntervalMs) {
      return []; // too soon: the same step ringing on
    }
    const swing = this.#max - this.#min;
    this.#resetSwing();
    const step: Step = {
      timestamp,
      lengthMeters: Math.min(
        this.#o.maxStepMeters,
        Math.max(this.#o.minStepMeters, this.#o.weinbergK * Math.sqrt(Math.sqrt(swing))),
      ),
    };
    const walking =
      this.#lastStep !== null && timestamp - this.#lastStep <= this.#o.maxStepIntervalMs;
    this.#lastStep = timestamp;
    if (!walking) {
      this.#pending = step; // maybe a jolt: wait for the next step
      return [];
    }
    const steps = this.#pending ? [this.#pending, step] : [step];
    this.#pending = null;
    return steps;
  }

  reset() {
    this.#lastTime = null;
    this.#lastStep = null;
    this.#pending = null;
    this.#resetSwing();
  }

  #resetSwing() {
    this.#inPeak = false;
    this.#max = -Infinity;
    this.#min = Infinity;
  }
}
