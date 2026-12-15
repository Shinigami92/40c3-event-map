import { describe, expect, it } from 'vitest';
import {
  angleDifference,
  headingFromOrientation,
  HeadingEstimator,
  lerpAngle,
  normalizeDegrees,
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
});
