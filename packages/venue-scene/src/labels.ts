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

/** A rectangle on the screen, in CSS pixels. */
export interface LabelBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LabelLayoutOptions {
  width: number;
  height: number;
  /** Rectangles that are taken already (other texts on the map): labels keep out of them. */
  reserved?: readonly LabelBox[];
  /** Scales c3nav's font sizes (its map uses rather large ones). */
  fontScale?: number;
  /** Space kept free around each label, in pixels. */
  padding?: number;
}

/** Average glyph width relative to the font size, for a sans-serif font. */
const GLYPH_WIDTH = 0.56;
const LINE_HEIGHT = 1.2;

type Box = LabelBox;

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const byPriority = (a: LabelCandidate, b: LabelCandidate) =>
  a.label.minZoom - b.label.minZoom || b.label.fontSize - a.label.fontSize;

/** The size of a label's text on screen, estimated as for the layout. */
const textSize = (text: string, fontSize: number) => ({
  width: text.length * fontSize * GLYPH_WIDTH,
  height: fontSize * LINE_HEIGHT,
});

/** The rectangle a text takes on the screen, centred on a point, with `padding` around it. */
export function labelBox(
  text: string,
  fontSize: number,
  x: number,
  y: number,
  padding = 0,
): LabelBox {
  const { width, height } = textSize(text, fontSize);
  return {
    left: x - width / 2 - padding,
    right: x + width / 2 + padding,
    top: y - height / 2 - padding,
    bottom: y + height / 2 + padding,
  };
}

/** Whether two rectangles on the screen overlap. */
export const boxesOverlap = (a: LabelBox, b: LabelBox) => overlaps(a, b);

/** The text at a screen point, with `slop` pixels around it. */
export function labelAt<T extends { text: string; x: number; y: number; fontSize: number }>(
  labels: readonly T[],
  x: number,
  y: number,
  slop = 4,
): T | null {
  return (
    labels.find((label) => {
      const { width, height } = textSize(label.text, label.fontSize);
      return (
        Math.abs(x - label.x) <= width / 2 + slop && Math.abs(y - label.y) <= height / 2 + slop
      );
    }) ?? null
  );
}

export function layoutLabels(
  candidates: readonly LabelCandidate[],
  options: LabelLayoutOptions,
): PlacedLabel[] {
  const { width, height, fontScale = 0.75, padding = 3, reserved = [] } = options;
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
  const boxes: Box[] = [...reserved];
  for (const { label, x, y } of [...inRange, ...beyond]) {
    const fontSize = Math.round(label.fontSize * fontScale);
    const size = textSize(label.text, fontSize);
    const halfWidth = size.width / 2 + padding;
    const halfHeight = size.height / 2 + padding;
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
