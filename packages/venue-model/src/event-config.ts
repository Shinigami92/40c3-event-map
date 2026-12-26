import { z } from 'zod';
import { compassSchema } from './schema.ts';

/** Event-specific configuration (see SPEC.md section 18). Lives in `events/<id>/event.json`. */
export const eventConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  venueId: z.string().min(1),
  startsAt: z.iso.date(),
  endsAt: z.iso.date(),
  timeZone: z.string().min(1),
  venueSource: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('c3nav'), baseUrl: z.url() }),
    /** OSM outlines plus hand-recorded facts, in `events/<id>/<facts>`. */
    z.object({
      kind: z.literal('osm'),
      facts: z.string().regex(/^[a-z0-9-]+\.json$/),
      /** What c3nav knows laid over the outlines, as `events/<id>/<c3nav>` describes. */
      c3nav: z
        .string()
        .regex(/^[a-z0-9-]+\.json$/)
        .optional(),
    }),
  ]),
  schedule: z
    .object({
      sources: z.array(z.url()).min(1),
      roomMapping: z.string().optional(),
      refreshIntervalSeconds: z.number().int().positive(),
    })
    .optional(),
  /**
   * Where north is on the venue map, copied into the venue model. c3nav maps carry no
   * georeference, so `mapBearing` is measured (docs/VENUE-DATA.md, "Where north is").
   */
  compass: compassSchema.optional(),
  /** Development-only events (fixtures) must never be enabled in production. */
  developmentOnly: z.boolean(),
  features: z.object({
    locationSharing: z.boolean(),
    friendConnections: z.boolean(),
    threeDimensionalMap: z.boolean(),
    manualPositioning: z.boolean(),
    schedule: z.boolean(),
  }),
});
export type EventConfig = z.infer<typeof eventConfigSchema>;
