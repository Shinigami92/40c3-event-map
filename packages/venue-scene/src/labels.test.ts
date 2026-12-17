import type { VenueLabel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { labelAt, labelBox, layoutLabels, type LabelCandidate } from './labels.ts';

const label = (text: string, extra: Partial<VenueLabel> = {}): VenueLabel => ({
  locationId: text,
  levelId: 'L0',
  point: [0, 0],
  text,
  minZoom: 0,
  maxZoom: 10,
  fontSize: 16,
  ...extra,
});
const at = (l: VenueLabel, x: number, y: number, pixelsPerMeter = 4): LabelCandidate => ({
  label: l,
  x,
  y,
  pixelsPerMeter,
});
const view = { width: 800, height: 600 };
const texts = (candidates: LabelCandidate[]) => layoutLabels(candidates, view).map((p) => p.text);

describe('layoutLabels', () => {
  it('shows labels from their minimum zoom (2^zoom pixels per metre)', () => {
    const hall = label('Hall', { minZoom: -10 });
    const bar = label('Bar', { minZoom: 2 }); // from 4 px per metre
    expect(texts([at(hall, 100, 100, 2), at(bar, 400, 400, 2)])).toEqual(['Hall']);
    expect(texts([at(hall, 100, 100, 4), at(bar, 400, 400, 4)])).toEqual(['Hall', 'Bar']);
  });

  it('drops overlapping labels, keeping the more important one', () => {
    const small = label('Small', { minZoom: 1, fontSize: 12 });
    const big = label('Big', { minZoom: 1, fontSize: 24 });
    const early = label('Early', { minZoom: -5, fontSize: 10 });
    expect(texts([at(small, 100, 100), at(big, 105, 102)])).toEqual(['Big']);
    expect(texts([at(big, 100, 100), at(early, 105, 102)])).toEqual(['Early']);
  });

  it('gives labels beyond their maximum zoom the lowest priority', () => {
    const overview = label('Overview', { minZoom: -10, maxZoom: 1, fontSize: 24 });
    const detail = label('Detail', { minZoom: 1, fontSize: 12 });
    expect(texts([at(overview, 100, 100, 4), at(detail, 102, 100, 4)])).toEqual(['Detail']);
    expect(texts([at(overview, 100, 100, 4), at(detail, 500, 100, 4)])).toEqual([
      'Detail',
      'Overview',
    ]);
  });

  it('keeps out of rectangles that are taken', () => {
    const candidates = [at(label('Hall 3'), 100, 100), at(label('Hall H'), 300, 100)];
    const taken = labelBox('Ada', 12, 110, 96, 3);
    expect(layoutLabels(candidates, { ...view, reserved: [taken] }).map((p) => p.text)).toEqual([
      'Hall H',
    ]);
  });

  it('skips labels off screen and scales font sizes', () => {
    const placed = layoutLabels([at(label('Out'), -200, 100), at(label('In'), 10, 10)], view);
    expect(placed).toEqual([{ locationId: 'In', text: 'In', x: 10, y: 10, fontSize: 12 }]);
  });
});

describe('labelAt', () => {
  // "Hall 3" at 16 px * 0.75: about 40 px wide and 14 px high.
  const placed = layoutLabels([at(label('Hall 3'), 100, 100), at(label('Hall H'), 300, 100)], view);

  it('finds the label under a point, with a little room around the text', () => {
    expect(labelAt(placed, 100, 100)?.text).toBe('Hall 3');
    expect(labelAt(placed, 118, 104)?.text).toBe('Hall 3');
    expect(labelAt(placed, 123, 110)?.text).toBe('Hall 3');
    expect(labelAt(placed, 300, 95)?.text).toBe('Hall H');
  });

  it('finds nothing beside the labels', () => {
    expect(labelAt(placed, 130, 100)).toBeNull();
    expect(labelAt(placed, 100, 115)).toBeNull();
    expect(labelAt(placed, 200, 100)).toBeNull();
  });
});
