import type { Polygon, VenueModel } from '@event-map/venue-model';
import { isPossiblyOutdated, type Position, type PositionSource } from './position.ts';

/*
 * Positions as they travel between friends (docs/CRYPTOGRAPHY.md, "Location envelope"): the
 * floor as a number, coordinates in millimetres, the accuracy in centimetres. This is the
 * mapping between that and `Position`; encryption is elsewhere (`packages/crypto`).
 */

/** How far outside the venue's outlines a position may lie, in metres: the forecourt, the
 * way to the station. */
export const VENUE_MARGIN_M = 250;

/** What the payload can carry: 1 m to 1 km. */
const MIN_ACCURACY_CM = 100;
const MAX_ACCURACY_CM = 100_000;

/** A position in the units of the payload. */
export interface WireFix {
  /**
   * The level's place in the venue model's list of levels. This makes the order of that list
   * part of the format: phones with an older map are around for a while, so a new level is
   * appended to the list, never put between others. How levels are shown goes by `order`.
   */
  floorIndex: number;
  xMm: number;
  yMm: number;
  accuracyCentimetres: number;
  /** 0 manual, 1 steps, 2 the device's location service. */
  source: 0 | 1 | 2;
  approximate: boolean;
  outdated: boolean;
}

/** The floors and the area a friend's position must lie in. */
export interface WireFrame {
  floors: number;
  minXMm: number;
  minYMm: number;
  maxXMm: number;
  maxYMm: number;
}

export interface VenueWire {
  readonly frame: WireFrame;
  /**
   * The position as it is sent, or null for one that is not sent: simulated, on a level the
   * venue does not have, or outside its area.
   */
  toWire(position: Position, now: number): WireFix | null;
  /** A received position, sent at `timestamp`, or null if the venue has no such floor. */
  fromWire(fix: WireFix, timestamp: number): Position | null;
}

const SOURCES: Partial<Record<PositionSource, WireFix['source']>> = {
  manual: 0,
  steps: 1,
  location: 2,
  sensor: 2,
};
const RECEIVED: Record<WireFix['source'], PositionSource> = {
  0: 'manual',
  1: 'steps',
  2: 'location',
};

export function createVenueWire(
  model: Pick<VenueModel, 'levels' | 'floors' | 'spaces' | 'areas'>,
): VenueWire {
  const levelIds = model.levels.map((level) => level.id);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const outlines: (Polygon | undefined)[] = [
    ...model.floors.map((floor) => floor.polygon),
    ...model.spaces.map((space) => space.polygon),
    ...model.areas.map((area) => area.polygon),
  ];
  for (const polygon of outlines) {
    for (const [x, y] of polygon?.[0] ?? []) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  // A venue without outlines has no area: nothing is sent or accepted.
  const mm = (metres: number) => Math.round(metres * 1000);
  const frame: WireFrame = Number.isFinite(minX)
    ? {
        floors: levelIds.length,
        minXMm: mm(minX - VENUE_MARGIN_M),
        minYMm: mm(minY - VENUE_MARGIN_M),
        maxXMm: mm(maxX + VENUE_MARGIN_M),
        maxYMm: mm(maxY + VENUE_MARGIN_M),
      }
    : { floors: 0, minXMm: 0, minYMm: 0, maxXMm: -1, maxYMm: -1 };

  return {
    frame,
    toWire(position, now) {
      const floorIndex = levelIds.indexOf(position.levelId);
      const source = SOURCES[position.source];
      const [xMm, yMm] = [mm(position.point[0]), mm(position.point[1])];
      if (
        floorIndex < 0 ||
        floorIndex >= frame.floors ||
        source === undefined ||
        !(xMm >= frame.minXMm && xMm <= frame.maxXMm) ||
        !(yMm >= frame.minYMm && yMm <= frame.maxYMm)
      ) {
        return null;
      }
      const accuracy = Math.round(position.accuracyMeters * 100);
      return {
        floorIndex,
        xMm,
        yMm,
        // Never better than the payload's minimum, whatever the estimate claims.
        accuracyCentimetres: Math.min(
          MAX_ACCURACY_CM,
          Math.max(MIN_ACCURACY_CM, Number.isFinite(accuracy) ? accuracy : MAX_ACCURACY_CM),
        ),
        source,
        approximate: position.approximate === true,
        outdated: isPossiblyOutdated(position, now),
      };
    },
    fromWire(fix, timestamp) {
      const levelId = levelIds[fix.floorIndex];
      if (levelId === undefined) return null;
      return {
        levelId,
        point: [fix.xMm / 1000, fix.yMm / 1000],
        accuracyMeters: fix.accuracyCentimetres / 100,
        timestamp,
        source: RECEIVED[fix.source],
        ...(fix.approximate ? { approximate: true } : {}),
        ...(fix.outdated ? { outdated: true } : {}),
      };
    },
  };
}
