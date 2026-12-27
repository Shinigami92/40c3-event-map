import { describe, expect, it } from 'vitest';
import {
  angleDifference,
  headingFromOrientation,
  HeadingEstimator,
  lerpAngle,
  normalizeDegrees,
  HEADING_CORRECTION,
  HeadingCorrection,
} from './heading.ts';

const close = (value: number | null, expected: number) => {
  expect(value).not.toBeNull();
  expect(Math.abs(angleDifference(value!, expected))).toBeLessThan(0.5);
};

describe('angles', () => {
  it('normalizes, takes the short way round and interpolates across north', () => {
    expect(normalizeDegrees(-90)).toBe(270);
    expect(normalizeDegrees(720)).toBe(0);
    expect(angleDifference(350, 10)).toBe(20);
    expect(angleDifference(10, 350)).toBe(-20);
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(0);
  });
});

describe('headingFromOrientation', () => {
  it('uses the top edge when the phone lies flat (alpha counts counter-clockwise)', () => {
    close(headingFromOrientation({ alpha: 0, beta: 0, gamma: 0 }), 0);
    close(headingFromOrientation({ alpha: 90, beta: 0, gamma: 0 }), 270);
    close(headingFromOrientation({ alpha: 270, beta: 0, gamma: 0 }), 90);
  });

  it('uses the back camera when upright, so lifting the phone keeps the heading', () => {
    for (const beta of [0, 30, 60, 89, 90]) {
      close(headingFromOrientation({ alpha: 300, beta, gamma: 0 }), 60);
    }
  });

  it('follows the screen orientation in landscape', () => {
    // Flat, rotated so the screen's top is the device's right edge (east when alpha = 0).
    close(headingFromOrientation({ alpha: 0, beta: 0, gamma: 0 }, 90), 90);
    // Upright in landscape: the back camera still decides.
    close(headingFromOrientation({ alpha: 0, beta: 0, gamma: -90 }, 90), 90);
  });
});

describe('HeadingEstimator', () => {
  it('passes absolute headings through', () => {
    const estimator = new HeadingEstimator();
    close(estimator.update({ alpha: 90, beta: 80, gamma: 0, absolute: true }), 270);
  });

  it('calibrates the iOS alpha frame while flat and keeps the heading when lifted', () => {
    const estimator = new HeadingEstimator();
    // alpha's zero is 40° off: a top edge pointing east (90) reads alpha = 310 here.
    const sample = (beta: number, compass: number | null) => ({
      alpha: 310,
      beta,
      gamma: 0,
      absolute: false,
      webkitCompassHeading: compass,
      webkitCompassAccuracy: 10,
    });
    close(estimator.update(sample(80, 123)), 123); // not calibrated yet: compass as is
    close(estimator.update(sample(5, 90)), 90);
    close(estimator.update(sample(85, 200)), 90); // upright: the iOS compass reading is ignored
    expect(estimator.update({ alpha: 0, beta: 0, gamma: 0, absolute: false })).toBeNull();
  });

  // Flat phone, top edge at alpha's zero: the compass reading is the offset itself.
  const flat = (alpha: number, compass: number) => ({
    alpha,
    beta: 0,
    gamma: 0,
    absolute: false,
    webkitCompassHeading: compass,
    webkitCompassAccuracy: 10,
  });
  /** Feeds 20 readings a second from `from` to `to` ms; returns the last heading. */
  const feed = (
    estimator: HeadingEstimator,
    from: number,
    to: number,
    reading: (t: number) => ReturnType<typeof flat>,
  ) => {
    let heading: number | null = null;
    for (let t = from; t <= to; t += 50) heading = estimator.update(reading(t), 0, t);
    return heading;
  };

  it('turns with the gyroscope and ignores compass jumps next to steel', () => {
    const estimator = new HeadingEstimator();
    close(
      feed(estimator, 0, 10_000, () => flat(0, 100)),
      100,
    );
    // The compass swings 50° for 20 s while the phone keeps pointing the same way.
    close(
      feed(estimator, 10_050, 30_000, () => flat(0, 150)),
      100,
    );
    // A real turn of 90° to the right (alpha counts counter-clockwise) shows at once.
    close(estimator.update(flat(270, 190), 0, 30_050), 190);
  });

  it('lets a steady compass correct the gyroscope slowly', () => {
    const estimator = new HeadingEstimator();
    feed(estimator, 0, 10_000, () => flat(0, 100));
    // The compass agrees on 110° from now on: within the gate, it is followed slowly.
    const after10s = feed(estimator, 10_050, 20_000, () => flat(0, 110))!;
    expect(angleDifference(100, after10s)).toBeGreaterThan(2);
    expect(angleDifference(100, after10s)).toBeLessThan(4);
    close(
      feed(estimator, 20_050, 200_000, () => flat(0, 110)),
      110,
    );
  });

  it('follows a compass that disagrees for a long time', () => {
    const estimator = new HeadingEstimator();
    feed(estimator, 0, 10_000, () => flat(0, 100));
    // 60° off for half a minute is not a passing disturbance: start following it.
    close(
      feed(estimator, 10_050, 39_000, () => flat(0, 160)),
      100,
    );
    close(
      feed(estimator, 39_050, 300_000, () => flat(0, 160)),
      160,
    );
  });

  it('aligns again when the gyroscope has a new zero after the background', () => {
    const estimator = new HeadingEstimator();
    feed(estimator, 0, 10_000, () => flat(0, 100));
    // Back after 20 s: `alpha` counts from elsewhere, the phone still points to 100°.
    close(estimator.update(flat(80, 100), 0, 30_000), 100);
    // With the same zero, a compass that is a little off changes nothing much.
    const other = new HeadingEstimator();
    feed(other, 0, 10_000, () => flat(0, 100));
    expect(other.update(flat(0, 115), 0, 30_000)).toBeLessThan(101);
  });
});

describe('HeadingCorrection', () => {
  const { holdMs, fadeMs } = HEADING_CORRECTION;

  it('holds for a while and then fades out', () => {
    const correction = new HeadingCorrection();
    expect(correction.at(0)).toBe(0);
    correction.turn(20, 1_000);
    correction.turn(15, 2_000);
    expect(correction.at(2_000 + holdMs)).toBe(35);
    expect(correction.at(2_000 + holdMs + fadeMs)).toBeCloseTo(35 / Math.E);
    expect(correction.at(2_000 + holdMs + 10 * fadeMs)).toBe(0);
  });

  it('goes on from what is left, the shorter way round', () => {
    const correction = new HeadingCorrection();
    correction.turn(40, 0);
    correction.turn(10, holdMs + fadeMs);
    expect(correction.at(holdMs + fadeMs)).toBeCloseTo(40 / Math.E + 10);
    correction.reset();
    correction.turn(200, 0);
    expect(correction.at(0)).toBe(-160);
  });
});
