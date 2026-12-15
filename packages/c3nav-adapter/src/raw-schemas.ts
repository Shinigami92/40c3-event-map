import { z } from 'zod';

/**
 * Schemas for the subset of c3nav API v2 responses that the adapter uses.
 * Derived from the live 39C3 API and c3nav's source (src/c3nav/mapdata/schemas).
 * Unknown fields are ignored.
 */

const position = z.tuple([z.number(), z.number()]);

export const rawPolygonSchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(position)),
});
export const rawLineStringSchema = z.object({
  type: z.literal('LineString'),
  coordinates: z.array(position),
});
export const rawPointSchema = z.object({ type: z.literal('Point'), coordinates: position });

/** Geometry the adapter does not understand (for example MultiPolygon) is kept as `unknown`. */
const anyGeometry = z.object({ type: z.string() }).loose().nullable();

const titled = {
  title: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
  effective_slug: z.string().nullable().optional(),
};

export const rawLevelSchema = z.object({
  id: z.number(),
  short_label: z.string(),
  title: z.string().nullable(),
  base_altitude: z.number(),
  default_height: z.number(),
  on_top_of: z.number().nullable(),
});

export const rawSpaceSchema = z.object({
  id: z.number(),
  level: z.number(),
  outside: z.boolean(),
  geometry: anyGeometry,
  ...titled,
});

export const rawAreaSchema = z.object({
  id: z.number(),
  space: z.number(),
  groups: z.array(z.number()),
  geometry: anyGeometry,
  ...titled,
});

export const rawPoiSchema = rawAreaSchema;

export const rawObstacleSchema = z.object({
  id: z.number(),
  space: z.number(),
  altitude: z.number(),
  height: z.number(),
  geometry: anyGeometry,
});

export const rawLineObstacleSchema = rawObstacleSchema.extend({ width: z.number() });

/** Columns, ramps and stairs have an ID; holes do not. */
export const rawSpaceFeatureSchema = z.object({
  id: z.number().optional(),
  space: z.number(),
  geometry: anyGeometry,
});

export const rawLocationGroupSchema = z.object({
  id: z.number(),
  title: z.string().nullable(),
  category: z.number(),
});

export const rawLocationRedirectSchema = z.object({
  slug: z.string(),
  target: z.number(),
});

/** Endpoint name → schema of one list item. The endpoint path is `/api/v2/mapdata/<name>/`. */
export const mapdataEndpoints = {
  levels: rawLevelSchema,
  spaces: rawSpaceSchema,
  areas: rawAreaSchema,
  pois: rawPoiSchema,
  obstacles: rawObstacleSchema,
  lineobstacles: rawLineObstacleSchema,
  columns: rawSpaceFeatureSchema,
  holes: rawSpaceFeatureSchema,
  ramps: rawSpaceFeatureSchema,
  stairs: rawSpaceFeatureSchema,
  locationgroups: rawLocationGroupSchema,
  locationredirects: rawLocationRedirectSchema,
} as const;

export type MapdataEndpoint = keyof typeof mapdataEndpoints;

export type RawBundle = {
  [K in MapdataEndpoint]: z.infer<(typeof mapdataEndpoints)[K]>[];
};

export const rawBundleMetaSchema = z.object({
  instance: z.url(),
  fetchedAt: z.iso.datetime(),
});
export type RawBundleMeta = z.infer<typeof rawBundleMetaSchema>;
