import { describe, expect, it } from 'vitest';
import {
  assemble,
  isSessionId,
  newSessionId,
  summarize,
  type FieldEvent,
  type SessionInfo,
} from './log.ts';

const session: SessionInfo = {
  id: '20261217-143005-k3f9',
  startedAt: '2026-12-17T13:30:05.000Z',
  userAgent: 'test',
  eventId: '40c3',
  venueOrigin: { lat: 53.56, lon: 9.98 },
};
const fix = (t: number, accuracy: number): FieldEvent => ({
  t,
  type: 'fix',
  lat: 53.56,
  lon: 9.98,
  accuracy,
  altitude: null,
  altitudeAccuracy: null,
  heading: null,
  speed: null,
});

describe('field log', () => {
  it('assembles the chunks of one session in order', () => {
    const log = assemble(session, [
      { sessionId: session.id, events: [fix(2000, 30)], motion: [2000, 9.8] },
      { sessionId: 'other', events: [fix(1, 1)], motion: [1, 1] },
      { sessionId: session.id, events: [{ t: 0, type: 'start' }], motion: [0, 9.7] },
    ]);
    expect(log.format).toBe('event-map/field-log/v1');
    expect(log.events.map((e) => e.t)).toEqual([0, 2000]);
    expect(log.motion).toEqual([2000, 9.8, 0, 9.7]);
    expect(log.imu).toEqual([]); // chunks from before the gyroscope was recorded
  });

  it('summarizes the fixes and counts', () => {
    const summary = summarize([
      { t: 0, type: 'start' },
      fix(1000, 40),
      fix(2000, 12),
      fix(3000, 25),
      { t: 3500, type: 'step', lengthMeters: 0.7 },
      { t: 4000, type: 'note', text: 'Hall B1 entrance' },
    ]);
    expect(summary).toMatchObject({
      durationMs: 4000,
      fixes: 3,
      medianAccuracy: 25,
      bestAccuracy: 12,
      steps: 1,
      notes: 1,
    });
  });

  it('names sessions so that only those names are accepted as files', () => {
    const id = newSessionId(new Date(2026, 11, 17, 14, 30, 5), () => 0.5);
    expect(id).toBe('20261217-143005-iiii');
    expect(isSessionId(id)).toBe(true);
    expect(isSessionId('../../etc/passwd')).toBe(false);
    expect(isSessionId(`${id}.json`)).toBe(false);
  });
});
