import type { VenueLabel } from '@event-map/venue-model';

/*
 * Map labels, placed in screen space like c3nav does on its 2D map:
 *
 * - zoom = log2(screen pixels per metre) at the label's position;
 * - a label appears from its `minZoom`; above its `maxZoom` it is still shown, but only after
 *   all labels still inside their range (it then mostly loses against them);
 * - in each group, labels that appear earlier (lower `minZoom`) and larger ones win;
 * - a label that would overlap one already placed is left out.
 */

export interface LabelCandidate {
  label: VenueLabel;
  /** Screen position in CSS pixels (origin top left). */
  x: number;
  y: number;
  /** Screen pixels per metre at the label's position. */
  pixelsPerMeter: number;
}

export interface PlacedLabel {
  locationId: string;
  text: string;
  x: number;
  y: number;
  fontSize: number;
}

export interface LabelLayoutOptions {
  width: number;
  height: number;
  /** Scales c3nav's font sizes (its map uses rather large ones). */
  fontScale?: number;
  /** Space kept free around each label, in pixels. */
  padding?: number;
}

/** Average glyph width relative to the font size, for a sans-serif font. */
const GLYPH_WIDTH = 0.56;
const LINE_HEIGHT = 1.2;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const byPriority = (a: LabelCandidate, b: LabelCandidate) =>
  a.label.minZoom - b.label.minZoom || b.label.fontSize - a.label.fontSize;

export function layoutLabels(
  candidates: readonly LabelCandidate[],
  options: LabelLayoutOptions,
): PlacedLabel[] {
  const { width, height, fontScale = 0.75, padding = 3 } = options;
  const inRange: LabelCandidate[] = [];
  const beyond: LabelCandidate[] = [];
  for (const candidate of candidates) {
    if (!(candidate.pixelsPerMeter > 0)) continue;
    const zoom = Math.log2(candidate.pixelsPerMeter);
    if (zoom < candidate.label.minZoom) continue;
    (zoom < candidate.label.maxZoom ? inRange : beyond).push(candidate);
  }
  inRange.sort(byPriority);
  beyond.sort(byPriority);

  const placed: PlacedLabel[] = [];
  const boxes: Box[] = [];
  for (const { label, x, y } of [...inRange, ...beyond]) {
    const fontSize = Math.round(label.fontSize * fontScale);
    const halfWidth = (label.text.length * fontSize * GLYPH_WIDTH) / 2 + padding;
    const halfHeight = (fontSize * LINE_HEIGHT) / 2 + padding;
    const box = {
      left: x - halfWidth,
      right: x + halfWidth,
      top: y - halfHeight,
      bottom: y + halfHeight,
    };
    if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue;
    if (boxes.some((other) => overlaps(box, other))) continue;
    boxes.push(box);
    placed.push({ locationId: label.locationId, text: label.text, x, y, fontSize });
  }
  return placed;
}
