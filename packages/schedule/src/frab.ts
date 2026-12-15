import { z } from 'zod';

/*
 * The subset of the frab-compatible schedule JSON (https://c3voc.de/schedule/schema.json)
 * that we use. zod strips all other fields, including speaker avatars and biographies,
 * which we deliberately do not pass on to clients.
 */

const nullableString = z.string().nullish();

export const frabPersonSchema = z.object({
  public_name: nullableString,
  name: nullableString,
});

export const frabEventSchema = z.object({
  guid: z.string().min(1),
  date: z.iso.datetime({ offset: true }),
  /** "HH:MM", sometimes "D:HH:MM" or "H:MM". */
  duration: z.string(),
  room: z.string(),
  title: z.string(),
  subtitle: nullableString,
  language: nullableString,
  track: nullableString,
  type: nullableString,
  abstract: nullableString,
  url: nullableString,
  persons: z.array(frabPersonSchema).default([]),
});
export type FrabEvent = z.infer<typeof frabEventSchema>;

export const frabRoomSchema = z.object({
  name: z.string(),
  guid: z.string().min(1),
  type: nullableString,
  description_en: nullableString,
  assembly: z.object({ guid: z.string().min(1), name: nullableString }).nullish(),
});

export const frabScheduleSchema = z.object({
  schedule: z.object({
    version: z.string(),
    conference: z.object({
      acronym: z.string(),
      title: z.string(),
      time_zone_name: z.string(),
      rooms: z.array(frabRoomSchema),
      days: z.array(
        z.object({
          index: z.number().int(),
          date: z.iso.date(),
          day_start: z.iso.datetime({ offset: true }),
          day_end: z.iso.datetime({ offset: true }),
          rooms: z.record(z.string(), z.array(frabEventSchema)),
        }),
      ),
    }),
  }),
});
export type FrabSchedule = z.infer<typeof frabScheduleSchema>;
