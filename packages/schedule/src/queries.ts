import type { MappedSchedule, ScheduleDay, ScheduleEvent } from './schedule.ts';

export const SOON_MINUTES = 30;

const ms = (iso: string) => Date.parse(iso);

export const isRunning = (event: ScheduleEvent, now: number) =>
  ms(event.start) <= now && now < ms(event.end);

export const startsSoon = (event: ScheduleEvent, now: number, soonMinutes = SOON_MINUTES) =>
  ms(event.start) > now && ms(event.start) - now <= soonMinutes * 60_000;

/** The conference day containing `now`; days often end after midnight. */
export function conferenceDayAt(days: readonly ScheduleDay[], now: number): ScheduleDay | null {
  return days.find((day) => ms(day.start) <= now && now < ms(day.end)) ?? null;
}

/** Events per venue location ID, sorted by start time. Unmapped rooms are skipped. */
export function eventsByLocation(schedule: MappedSchedule): Map<string, ScheduleEvent[]> {
  const result = new Map<string, ScheduleEvent[]>();
  for (const event of schedule.events) {
    const location = schedule.roomLocations[event.roomGuid];
    if (!location) continue;
    let list = result.get(location.locationId);
    if (!list) result.set(location.locationId, (list = []));
    list.push(event);
  }
  return result;
}

export interface LocationAgenda {
  current: ScheduleEvent[];
  next: ScheduleEvent[];
  /** All events of the conference day containing `now` (or of the next day, between days). */
  day: ScheduleEvent[];
  dayInfo: ScheduleDay | null;
}

export function locationAgenda(
  events: readonly ScheduleEvent[],
  days: readonly ScheduleDay[],
  now: number,
  nextCount = 3,
): LocationAgenda {
  const dayInfo =
    conferenceDayAt(days, now) ?? days.find((day) => ms(day.start) > now) ?? days.at(-1) ?? null;
  return {
    current: events.filter((e) => isRunning(e, now)),
    next: events.filter((e) => ms(e.start) > now).slice(0, nextCount),
    day: dayInfo
      ? events.filter((e) => ms(e.start) < ms(dayInfo.end) && ms(e.end) > ms(dayInfo.start))
      : [],
    dayInfo,
  };
}

export type LocationStatus = 'now' | 'soon';

/** Which locations have a running event, or one starting within `soonMinutes`. */
export function locationStatuses(
  byLocation: ReadonlyMap<string, readonly ScheduleEvent[]>,
  now: number,
  soonMinutes = SOON_MINUTES,
): Map<string, LocationStatus> {
  const statuses = new Map<string, LocationStatus>();
  for (const [locationId, events] of byLocation) {
    if (events.some((e) => isRunning(e, now))) statuses.set(locationId, 'now');
    else if (events.some((e) => startsSoon(e, now, soonMinutes))) statuses.set(locationId, 'soon');
  }
  return statuses;
}

/** Case-insensitive search over title, subtitle, speakers, track and room name. */
export function searchEvents(
  schedule: MappedSchedule,
  query: string,
  roomNames: ReadonlyMap<string, string>,
): ScheduleEvent[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return schedule.events.slice();
  return schedule.events.filter((event) => {
    const haystack = [
      event.title,
      event.subtitle,
      event.track,
      roomNames.get(event.roomGuid),
      ...event.persons,
    ]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Offset of `timeZone` from UTC at `at`, in milliseconds. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - (at - (at % 1000));
}

/**
 * The instant of a wall-clock time in the event's time zone, for example
 * `zonedTime('2025-12-28', '14:00', 'Europe/Berlin')`. Independent of the device's time zone.
 */
export function zonedTime(date: string, time: string, timeZone: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  // Two passes, so that times next to a daylight saving change resolve correctly.
  const first = naive - zoneOffset(naive, timeZone);
  return naive - zoneOffset(first, timeZone);
}

/** Formatting in the event's time zone, independent of the device's time zone. */
export function createFormatters(timeZone: string, locale = 'en-GB') {
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  return {
    time: (iso: string | number) => time.format(new Date(iso)),
    day: (iso: string | number) => day.format(new Date(iso)),
    dayTime: (iso: string | number) =>
      `${day.format(new Date(iso))}, ${time.format(new Date(iso))}`,
    range: (event: ScheduleEvent) =>
      `${time.format(new Date(event.start))}–${time.format(new Date(event.end))}`,
    durationMinutes: (event: ScheduleEvent) =>
      Math.round((ms(event.end) - ms(event.start)) / 60_000),
  };
}
