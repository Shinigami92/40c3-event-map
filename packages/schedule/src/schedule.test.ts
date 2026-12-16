import { buildLocationIndex, type VenueModel } from '@event-map/venue-model';
import { describe, expect, it } from 'vitest';
import { frabScheduleSchema } from './frab.ts';
import {
  conferenceDayAt,
  createFormatters,
  eventsByLocation,
  locationAgenda,
  locationStatuses,
  searchEvents,
  zonedTime,
} from './queries.ts';
import { resolveRoomLocations } from './room-mapping.ts';
import {
  normalizeFrabSchedule,
  parseDurationMinutes,
  scheduleEventSchema,
  webUrl,
  type MappedSchedule,
} from './schedule.ts';

const frabEvent = (guid: string, date: string, duration: string, room: string, title: string) => ({
  guid,
  date,
  duration,
  room,
  title,
  subtitle: null,
  language: 'en',
  track: 'Hardware',
  type: 'Talk',
  abstract: 'About things.',
  url: `https://example.org/${guid}`,
  persons: [{ public_name: 'Ada', avatar: 'https://cfp.example/avatar.png', biography: 'secret' }],
});

const frab = frabScheduleSchema.parse({
  schedule: {
    version: 'v1',
    conference: {
      acronym: 'test',
      title: 'Test Congress',
      time_zone_name: 'Europe/Berlin',
      rooms: [
        { name: 'Stage', guid: 'room-stage', assembly: null },
        { name: 'Workshop', guid: 'room-ws', assembly: { guid: 'asm-1', name: 'Assembly' } },
        { name: 'Bar', guid: 'room-bar' },
        { name: 'Nowhere', guid: 'room-none' },
      ],
      days: [
        {
          index: 1,
          date: '2025-12-27',
          day_start: '2025-12-27T11:00:00+01:00',
          day_end: '2025-12-28T06:00:00+01:00',
          rooms: {
            Stage: [
              frabEvent('e1', '2025-12-27T14:00:00+01:00', '00:40', 'Stage', 'Opening'),
              frabEvent('e2', '2025-12-27T23:30:00+01:00', '01:00', 'Stage', 'Late Night Hacking'),
            ],
            Workshop: [
              frabEvent('e3', '2025-12-27T14:20:00+01:00', '1:30', 'Workshop', 'Soldering'),
            ],
            Ghost: [frabEvent('e4', '2025-12-27T15:00:00+01:00', '00:30', 'Ghost', 'Lost talk')],
          },
        },
        {
          index: 2,
          date: '2025-12-28',
          day_start: '2025-12-28T11:00:00+01:00',
          day_end: '2025-12-29T06:00:00+01:00',
          rooms: {
            Stage: [
              frabEvent('e5', '2025-12-28T12:00:00+01:00', '00:30', 'Stage', 'Day two'),
              frabEvent('e1', '2025-12-27T14:00:00+01:00', '00:40', 'Stage', 'Opening'),
            ],
          },
        },
      ],
    },
  },
});

const square = (x: number, y: number): [number, number][][] => [
  [
    [x, y],
    [x + 4, y],
    [x + 4, y + 4],
    [x, y + 4],
  ],
];

const venue: VenueModel = {
  schemaVersion: 1,
  id: 'v',
  name: 'Venue',
  source: { kind: 'c3nav', instance: 'x', fetchedAt: 'x', license: null, notes: [] },
  levels: [
    {
      id: 'L0',
      shortLabel: '0',
      name: 'Ground',
      baseAltitude: 0,
      defaultHeight: 3,
      kind: 'floor',
      order: 0,
    },
  ],
  floors: [],
  spaces: [{ id: 'space-hall', levelId: 'L0', outside: false, slug: 'hall', name: 'Hall' }],
  areas: [
    {
      id: 'area-stage',
      levelId: 'L0',
      spaceId: 'space-hall',
      groups: [],
      polygon: square(0, 0),
      slug: 'stage',
    },
    { id: 'area-asm', levelId: 'L0', groups: [], polygon: square(10, 0), name: 'Assembly' },
  ],
  obstacles: [],
  lineObstacles: [],
  columns: [],
  holes: [],
  ramps: [],
  stairs: [],
  pois: [{ id: 'poi-bar', levelId: 'L0', spaceId: 'space-hall', groups: [], position: [8, 8] }],
  elevators: [],
  labels: [],
  aliases: { 'room-stage': 'area-asm', 'asm-1': 'area-asm' },
};

describe('parseDurationMinutes', () => {
  it.each([
    ['00:30', 30],
    ['1:30', 90],
    ['1:02:00', 26 * 60],
  ])('parses %s', (input, minutes) => expect(parseDurationMinutes(input)).toBe(minutes));

  it('rejects garbage', () => expect(() => parseDurationMinutes('soon')).toThrow());
});

describe('webUrl', () => {
  it('keeps http and https links only', () => {
    expect(webUrl('https://events.ccc.de/x')).toBe('https://events.ccc.de/x');
    expect(webUrl('http://example.org/')).toBe('http://example.org/');
    for (const text of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'nope']) {
      expect(webUrl(text)).toBeUndefined();
    }
  });

  it('is enforced by the schedule schema', () => {
    const event = scheduleEventSchema.parse({
      guid: 'g',
      title: 't',
      start: '2026-12-27T10:00:00.000Z',
      end: '2026-12-27T11:00:00.000Z',
      roomGuid: 'r',
      persons: [],
      url: 'https://example.org/',
    });
    expect(() => scheduleEventSchema.parse({ ...event, url: 'javascript:alert(1)' })).toThrow();
  });
});

describe('normalizeFrabSchedule', () => {
  const { schedule, warnings } = normalizeFrabSchedule(frab);

  it('converts times to UTC and computes end times across midnight', () => {
    const late = schedule.events.find((e) => e.guid === 'e2')!;
    expect(late.start).toBe('2025-12-27T22:30:00.000Z');
    expect(late.end).toBe('2025-12-27T23:30:00.000Z');
    expect(schedule.days[0]).toMatchObject({ start: '2025-12-27T10:00:00.000Z' });
  });

  it('keeps speaker names only, no avatars or biographies', () => {
    const opening = schedule.events.find((e) => e.guid === 'e1')!;
    expect(opening.persons).toEqual(['Ada']);
    expect(JSON.stringify(schedule)).not.toContain('avatar');
    expect(JSON.stringify(schedule)).not.toContain('secret');
  });

  it('sorts events, drops duplicates and keeps events of unknown rooms', () => {
    expect(schedule.events.map((e) => e.guid)).toEqual(['e1', 'e3', 'e4', 'e2', 'e5']);
    expect(warnings).toContain('duplicate event e1 (Opening)');
    expect(warnings).toContain('room "Ghost" is not in the room list');
    expect(schedule.events.find((e) => e.guid === 'e4')!.roomGuid).toBe('room-name:Ghost');
  });
});

describe('resolveRoomLocations', () => {
  const { schedule } = normalizeFrabSchedule(frab);
  const index = buildLocationIndex(venue);

  it('applies manual entry, room GUID, assembly GUID in that order', () => {
    const result = resolveRoomLocations(schedule.rooms, index, {
      rooms: {
        'room-stage': { room: 'Stage', location: 'stage' },
        'room-bar': { room: 'Bar', location: 'poi-bar' },
      },
    });
    expect(result.roomLocations).toEqual({
      'room-stage': { locationId: 'area-stage', via: 'manual' },
      'room-ws': { locationId: 'area-asm', via: 'assembly' },
      'room-bar': { locationId: 'poi-bar', via: 'manual' },
    });
    expect(result.unmapped.map((r) => r.guid)).toEqual(['room-none', 'room-name:Ghost']);
    expect(result.errors).toEqual([]);
  });

  it('falls back to the room GUID alias without a manual entry', () => {
    const result = resolveRoomLocations(schedule.rooms, index);
    expect(result.roomLocations['room-stage']).toEqual({ locationId: 'area-asm', via: 'room' });
  });

  it('reports manual entries to unknown locations as errors', () => {
    const result = resolveRoomLocations(schedule.rooms, index, {
      rooms: { 'room-none': { room: 'Nowhere', location: 'does-not-exist' } },
    });
    expect(result.errors).toEqual([
      'manual entry for "Nowhere" (room-none): unknown location "does-not-exist"',
    ]);
  });
});

describe('queries', () => {
  const { schedule } = normalizeFrabSchedule(frab);
  const index = buildLocationIndex(venue);
  const mapped: MappedSchedule = {
    schemaVersion: 1,
    generatedAt: '2025-12-01T00:00:00.000Z',
    ...schedule,
    roomLocations: resolveRoomLocations(schedule.rooms, index).roomLocations,
  };
  const at = (iso: string) => Date.parse(iso);
  const byLocation = eventsByLocation(mapped);

  it('assigns the conference day across midnight', () => {
    expect(conferenceDayAt(schedule.days, at('2025-12-28T02:00:00+01:00'))?.index).toBe(1);
    expect(conferenceDayAt(schedule.days, at('2025-12-28T08:00:00+01:00'))).toBeNull();
  });

  it('marks running and upcoming events per location', () => {
    const statuses = locationStatuses(byLocation, at('2025-12-27T14:10:00+01:00'));
    // Stage (e1, running) and Workshop (e3, in 10 minutes) share the assembly area.
    expect(statuses.get('area-asm')).toBe('now');
    const soon = locationStatuses(byLocation, at('2025-12-27T13:45:00+01:00'));
    expect(soon.get('area-asm')).toBe('soon');
    expect(locationStatuses(byLocation, at('2025-12-27T12:00:00+01:00')).size).toBe(0);
  });

  it('lists current, next and day events, including overlapping ones', () => {
    const events = byLocation.get('area-asm')!;
    const agenda = locationAgenda(events, schedule.days, at('2025-12-27T14:30:00+01:00'));
    expect(agenda.current.map((e) => e.guid)).toEqual(['e1', 'e3']);
    expect(agenda.next.map((e) => e.guid)).toEqual(['e2', 'e5']);
    expect(agenda.day.map((e) => e.guid)).toEqual(['e1', 'e3', 'e2']);
    expect(agenda.dayInfo?.index).toBe(1);
  });

  it('searches titles, speakers and room names', () => {
    const rooms = new Map(schedule.rooms.map((r) => [r.guid, r.name]));
    expect(searchEvents(mapped, 'solder', rooms).map((e) => e.guid)).toEqual(['e3']);
    expect(searchEvents(mapped, 'ada stage', rooms).map((e) => e.guid)).toEqual(['e1', 'e2', 'e5']);
  });

  it('formats times in the event time zone', () => {
    const format = createFormatters('Europe/Berlin');
    const late = schedule.events.find((e) => e.guid === 'e2')!;
    expect(format.range(late)).toBe('23:30–00:30');
    expect(format.day(late.start)).toBe('Sat 27 Dec');
  });

  it('converts wall-clock times in the event time zone', () => {
    expect(new Date(zonedTime('2025-12-28', '14:00', 'Europe/Berlin')).toISOString()).toBe(
      '2025-12-28T13:00:00.000Z',
    );
    // Summer time (UTC+2) and the day clocks go forward.
    expect(new Date(zonedTime('2026-07-01', '14:00', 'Europe/Berlin')).toISOString()).toBe(
      '2026-07-01T12:00:00.000Z',
    );
    expect(new Date(zonedTime('2026-03-29', '12:00', 'Europe/Berlin')).toISOString()).toBe(
      '2026-03-29T10:00:00.000Z',
    );
  });
});
