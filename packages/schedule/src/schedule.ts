import { z } from 'zod';
import type { FrabSchedule } from './frab.ts';

// Zod without generated code: the app's Content Security Policy does not allow `Function`
// (apps/web/security-headers), and Zod would try it.
z.config({ jitless: true });

/*
 * Normalized schedule, as served to clients from our own origin (SPEC.md §6, "Fetching and
 * privacy"). Clients always download the whole document and filter locally.
 * All timestamps are UTC ISO strings; display uses `timeZone`.
 */

export const scheduleRoomSchema = z.object({
  guid: z.string(),
  name: z.string(),
  type: z.string().optional(),
  assemblyGuid: z.string().optional(),
  description: z.string().optional(),
});
export type ScheduleRoom = z.infer<typeof scheduleRoomSchema>;

export const scheduleEventSchema = z.object({
  guid: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  roomGuid: z.string(),
  track: z.string().optional(),
  type: z.string().optional(),
  language: z.string().optional(),
  abstract: z.string().optional(),
  persons: z.array(z.string()),
  /** Link to the official event page: http or https only, never `javascript:` or `data:`. */
  url: z.url({ protocol: /^https?$/ }).optional(),
});
export type ScheduleEvent = z.infer<typeof scheduleEventSchema>;

/** `text` if it is an http or https URL, which is safe to link to; otherwise undefined. */
export function webUrl(text: string): string | undefined {
  try {
    const { protocol } = new URL(text);
    return protocol === 'https:' || protocol === 'http:' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** A conference day; it usually runs past midnight (for example 11:00 to 06:00). */
export const scheduleDaySchema = z.object({
  index: z.number().int(),
  date: z.iso.date(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
});
export type ScheduleDay = z.infer<typeof scheduleDaySchema>;

export const roomLocationSchema = z.object({
  locationId: z.string(),
  /** How the room was placed: manual entry, its own Hub GUID, or its assembly's Hub GUID. */
  via: z.enum(['manual', 'room', 'assembly']),
});
export type RoomLocation = z.infer<typeof roomLocationSchema>;

export const mappedScheduleSchema = z.object({
  schemaVersion: z.literal(1),
  version: z.string(),
  generatedAt: z.iso.datetime(),
  title: z.string(),
  acronym: z.string(),
  timeZone: z.string(),
  days: z.array(scheduleDaySchema),
  rooms: z.array(scheduleRoomSchema),
  events: z.array(scheduleEventSchema),
  /** Room GUID → venue location. Rooms without an entry are unmapped. */
  roomLocations: z.record(z.string(), roomLocationSchema),
});
export type MappedSchedule = z.infer<typeof mappedScheduleSchema>;
export type Schedule = Omit<MappedSchedule, 'schemaVersion' | 'generatedAt' | 'roomLocations'>;

/** Parses frab durations ("00:30", "1:30", "1:02:00" = 1 day 2 hours) into minutes. */
export function parseDurationMinutes(duration: string): number {
  const parts = duration.split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !Number.isInteger(p) || p < 0)) {
    throw new Error(`invalid duration "${duration}"`);
  }
  const [days, hours, minutes] = parts.length === 3 ? parts : [0, ...parts];
  return days! * 24 * 60 + hours! * 60 + minutes!;
}

const toUtc = (iso: string) => new Date(iso).toISOString();
const optional = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};
const omitUndefined = <T extends object>(object: T) =>
  Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined)) as T;

export interface NormalizeResult {
  schedule: Schedule;
  warnings: string[];
}

export function normalizeFrabSchedule(frab: FrabSchedule): NormalizeResult {
  const warnings: string[] = [];
  const { conference } = frab.schedule;

  const rooms: ScheduleRoom[] = conference.rooms.map((room) =>
    omitUndefined({
      guid: room.guid,
      name: room.name,
      type: optional(room.type),
      assemblyGuid: room.assembly?.guid,
      description: optional(room.description_en),
    }),
  );
  const roomByName = new Map(rooms.map((room) => [room.name, room]));

  const events: ScheduleEvent[] = [];
  const seen = new Set<string>();
  for (const day of conference.days) {
    for (const [roomName, roomEvents] of Object.entries(day.rooms)) {
      for (const event of roomEvents) {
        if (seen.has(event.guid)) {
          warnings.push(`duplicate event ${event.guid} (${event.title})`);
          continue;
        }
        seen.add(event.guid);
        let room = roomByName.get(event.room) ?? roomByName.get(roomName);
        if (!room) {
          // Keep the event; its room simply cannot be mapped.
          room = { guid: `room-name:${event.room}`, name: event.room };
          rooms.push(room);
          roomByName.set(room.name, room);
          warnings.push(`room "${event.room}" is not in the room list`);
        }
        const start = new Date(event.date);
        const end = new Date(start.getTime() + parseDurationMinutes(event.duration) * 60_000);
        const url = optional(event.url);
        events.push(
          omitUndefined({
            guid: event.guid,
            title: event.title.trim(),
            subtitle: optional(event.subtitle),
            start: start.toISOString(),
            end: end.toISOString(),
            roomGuid: room.guid,
            track: optional(event.track),
            type: optional(event.type),
            language: optional(event.language),
            abstract: optional(event.abstract),
            persons: event.persons
              .map((p) => optional(p.public_name) ?? optional(p.name))
              .filter((name): name is string => name !== undefined),
            url: url && webUrl(url),
          }),
        );
      }
    }
  }
  events.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));

  return {
    schedule: {
      version: frab.schedule.version,
      title: conference.title,
      acronym: conference.acronym,
      timeZone: conference.time_zone_name,
      days: conference.days.map((day) => ({
        index: day.index,
        date: day.date,
        start: toUtc(day.day_start),
        end: toUtc(day.day_end),
      })),
      rooms,
      events,
    },
    warnings,
  };
}
