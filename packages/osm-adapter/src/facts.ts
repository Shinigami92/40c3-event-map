import { z } from 'zod';

/*
 * Facts recorded by hand for a venue built from OpenStreetMap outlines
 * (`events/<id>/venue-facts.json`, docs/VENUE-DATA.md). Only facts and OSM references:
 * geometry always comes from OSM.
 */

const slug = z.string().regex(/^[a-z0-9-]+$/);

export const venueFactsSchema = z.object({
  description: z.string(),
  name: z.string().min(1),
  /** The local frame's origin: x and y are metres east and north of it. */
  origin: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  levels: z
    .array(
      z.object({
        id: slug,
        shortLabel: z.string(),
        name: z.string(),
        baseAltitude: z.number(),
        defaultHeight: z.number().positive(),
        note: z.string().optional(),
      }),
    )
    .min(1),
  /** Halls and foyers: a named space on each of their levels, outlined by an OSM way. */
  halls: z.array(
    z.object({
      id: slug,
      name: z.string().min(1),
      osmWay: z.number().int().positive(),
      levels: z.array(slug).min(1),
      clearHeight: z.number().positive().optional(),
    }),
  ),
  /** Walkable outlines between halls (for example roofed areas), without a name. */
  connectors: z.array(
    z.object({
      id: slug,
      osmWay: z.number().int().positive(),
      levels: z.array(slug).min(1),
      note: z.string().optional(),
    }),
  ),
  entrances: z.array(
    z.object({ id: slug, name: z.string().min(1), osmNode: z.number().int().positive() }),
  ),
  /** What the model does not have, shown in the model's notes. */
  missing: z.array(z.string()),
});
export type VenueFacts = z.infer<typeof venueFactsSchema>;
