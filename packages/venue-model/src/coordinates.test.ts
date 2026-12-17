import { describe, expect, it } from 'vitest';
import { compassToMapHeading, mapToTrueHeading } from './coordinates.ts';

describe('compass headings on the map', () => {
  it('leaves headings alone without compass data', () => {
    expect(compassToMapHeading(undefined, 90)).toBe(90);
    expect(mapToTrueHeading(undefined, 90)).toBe(90);
  });

  it('adds the declination on a north-up map', () => {
    // Magnetic north is 4° east of true north: a compass reading of 0° faces 4° true.
    expect(compassToMapHeading({ mapBearing: 0, declination: 4 }, 0)).toBe(4);
  });

  it('turns headings into a map that is not drawn north-up', () => {
    // The map's +y points 53° east of north: walking true north-east (45°) goes 8° left of +y.
    const compass = { mapBearing: 53, declination: 4 };
    expect(compassToMapHeading(compass, 41)).toBe(352);
    expect(mapToTrueHeading(compass, 352)).toBe(45);
    expect(mapToTrueHeading(compass, 0)).toBe(53);
  });
});
