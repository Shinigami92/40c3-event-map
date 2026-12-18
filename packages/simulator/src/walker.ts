import type { Point2D } from '@event-map/venue-model';
import type { Route } from '@event-map/routing';

/** Seconds a staircase takes at 1.2 m/s; slower walkers take longer. */
export const STAIRS_SECONDS = 15;

interface Segment {
  /** Level while on this segment; stairs and elevator rides switch to `toLevelId` halfway. */
  levelId: string;
  toLevelId: string;
  from: Point2D;
  to: Point2D;
  start: number;
  duration: number;
}

export interface WalkerPosition {
  levelId: string;
  point: Point2D;
  done: boolean;
}

/**
 * Walks along a route at a constant speed, taking stairs at the transitions. At an
 * elevator it waits for the car and rides, for the times the route estimates, whatever
 * the walking speed.
 */
export class RouteWalker {
  readonly #segments: Segment[] = [];
  readonly durationSeconds: number;

  constructor(route: Route, speed: number) {
    let time = 0;
    route.legs.forEach((leg, i) => {
      for (let k = 0; k + 1 < leg.points.length; k++) {
        const from = leg.points[k]!;
        const to = leg.points[k + 1]!;
        const duration = Math.hypot(to[0] - from[0], to[1] - from[1]) / speed;
        this.#segments.push({
          levelId: leg.levelId,
          toLevelId: leg.levelId,
          from,
          to,
          start: time,
          duration,
        });
        time += duration;
      }
      const transition = route.transitions[i];
      if (transition?.kind === 'elevator') {
        const at = { from: transition.point, to: transition.point };
        this.#segments.push(
          {
            levelId: transition.fromLevelId,
            toLevelId: transition.fromLevelId,
            ...at,
            start: time,
            duration: transition.waitSeconds,
          },
          {
            levelId: transition.fromLevelId,
            toLevelId: transition.toLevelId,
            ...at,
            start: time + transition.waitSeconds,
            duration: transition.rideSeconds,
          },
        );
        time += transition.waitSeconds + transition.rideSeconds;
      } else if (transition) {
        const duration = (STAIRS_SECONDS * 1.2) / speed;
        this.#segments.push({
          levelId: transition.fromLevelId,
          toLevelId: transition.toLevelId,
          from: transition.point,
          to: transition.point,
          start: time,
          duration,
        });
        time += duration;
      }
    });
    this.durationSeconds = time;
  }

  at(elapsedSeconds: number): WalkerPosition {
    const segments = this.#segments;
    const last = segments.at(-1);
    if (!last || elapsedSeconds >= this.durationSeconds) {
      return { levelId: last?.toLevelId ?? '', point: last?.to ?? [0, 0], done: true };
    }
    // Routes have few segments: a linear scan is fine.
    const segment = segments.find((s) => elapsedSeconds < s.start + s.duration) ?? last;
    const t = segment.duration > 0 ? (elapsedSeconds - segment.start) / segment.duration : 1;
    return {
      levelId: t < 0.5 ? segment.levelId : segment.toLevelId,
      point: [
        segment.from[0] + (segment.to[0] - segment.from[0]) * t,
        segment.from[1] + (segment.to[1] - segment.from[1]) * t,
      ],
      done: false,
    };
  }
}
