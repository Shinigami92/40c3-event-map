import { z } from 'zod';

// Zod without generated code: the app's Content Security Policy does not allow `Function`
// (apps/web/security-headers), and Zod would try it.
z.config({ jitless: true });

/**
 * Generic, renderer-independent venue model.
 *
 * Coordinate system (see docs/VENUE-DATA.md, "Internal coordinate system"):
 * - x/y in metres on the horizontal plane, in the source's local frame (c3nav: no WGS84
 *   georeference; OSM: around `source.origin`). y points to "map north": true north for OSM
 *   models, for c3nav whatever way the map was drawn (`compass.mapBearing` says which).
 * - Altitudes in metres, using the source's altitude reference.
 */

export const point2DSchema = z.tuple([z.number(), z.number()]);
export type Point2D = z.infer<typeof point2DSchema>;

/** A polygon as a list of rings: the first ring is the outer boundary, the rest are holes. */
export const polygonSchema = z.array(z.array(point2DSchema).min(3)).min(1);
export type Polygon = z.infer<typeof polygonSchema>;

export const lineStringSchema = z.array(point2DSchema).min(2);
export type LineString = z.infer<typeof lineStringSchema>;

const idSchema = z.string().min(1);

export const venueLevelSchema = z.object({
  id: idSchema,
  shortLabel: z.string(),
  name: z.string(),
  /** Altitude of the level's floor. */
  baseAltitude: z.number(),
  /** Default room height on this level. */
  defaultHeight: z.number().positive(),
  /** `intermediate` levels sit between two floors (stair landings, mezzanines). */
  kind: z.enum(['floor', 'intermediate']),
  onTopOf: idSchema.optional(),
  /** Sort key: lower values are lower in the building. */
  order: z.number(),
});
export type VenueLevel = z.infer<typeof venueLevelSchema>;

const onLevel = { id: idSchema, levelId: idSchema };

export const floorSchema = z.object({
  ...onLevel,
  polygon: polygonSchema,
  /** True when the outline is approximated and not taken from authoritative data. */
  synthetic: z.boolean(),
});
export type VenueFloor = z.infer<typeof floorSchema>;

export const spaceSchema = z.object({
  ...onLevel,
  name: z.string().optional(),
  slug: z.string().optional(),
  outside: z.boolean(),
  /** Absent when the source does not expose the geometry. */
  polygon: polygonSchema.optional(),
  /** A representative point, for spaces whose outline the source does not expose. */
  point: point2DSchema.optional(),
});
export type VenueSpace = z.infer<typeof spaceSchema>;

export const areaSchema = z.object({
  ...onLevel,
  spaceId: idSchema.optional(),
  name: z.string().optional(),
  slug: z.string().optional(),
  groups: z.array(z.string()),
  polygon: polygonSchema,
});
export type VenueArea = z.infer<typeof areaSchema>;

export const obstacleSchema = z.object({
  ...onLevel,
  polygon: polygonSchema,
  /** Height of the obstacle's base above the level floor. */
  altitude: z.number(),
  height: z.number().nonnegative(),
});
export type VenueObstacle = z.infer<typeof obstacleSchema>;

export const lineObstacleSchema = z.object({
  ...onLevel,
  line: lineStringSchema,
  width: z.number().positive(),
  altitude: z.number(),
  height: z.number().nonnegative(),
});
export type VenueLineObstacle = z.infer<typeof lineObstacleSchema>;

export const simplePolygonFeatureSchema = z.object({ ...onLevel, polygon: polygonSchema });
export type VenuePolygonFeature = z.infer<typeof simplePolygonFeatureSchema>;

export const stairSchema = z.object({
  ...onLevel,
  line: lineStringSchema,
  /** The flight this step belongs to, which draws it (`VenueModel.flights`). */
  flightId: idSchema.optional(),
});
export type VenueStair = z.infer<typeof stairSchema>;

/**
 * A straight escalator or flight of stairs between two floors, on the intermediate level
 * between them. A staircase that turns has two. For drawing only: routes go by `stairs`.
 */
export const flightSchema = z.object({
  ...onLevel,
  kind: z.enum(['escalator', 'stairs']),
  /** The low end, in the middle of the flight. */
  from: point2DSchema,
  /** The high end. */
  to: point2DSchema,
  width: z.number().positive(),
  /** Heights of the two ends above the floor of `levelId`, like the altitude of an obstacle. */
  bottom: z.number(),
  top: z.number(),
  /** Stairs: where each step rises, in metres from `from`, going up. */
  steps: z.array(z.number()).optional(),
  /** Stairs that turn: the landing at the high end, where the next flight begins. */
  landing: polygonSchema.optional(),
});
export type VenueFlight = z.infer<typeof flightSchema>;

export const poiSchema = z.object({
  ...onLevel,
  spaceId: idSchema.optional(),
  name: z.string().optional(),
  slug: z.string().optional(),
  groups: z.array(z.string()),
  position: point2DSchema,
});
export type VenuePoi = z.infer<typeof poiSchema>;

export const elevatorStopSchema = z.object({
  /** A floor level (never an intermediate level). */
  levelId: idSchema,
  /** Representative point of the car on this level. */
  point: point2DSchema,
  /** The source location (space) of this stop, if any. */
  locationId: idSchema.optional(),
});
export type VenueElevatorStop = z.infer<typeof elevatorStopSchema>;

/**
 * An elevator that connects floors (for step-free routes). Only those with at least two
 * stops on known floors are listed.
 */
export const elevatorSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** Ordered from the lowest floor up. */
  stops: z.array(elevatorStopSchema).min(2),
  /**
   * False when the elevator was derived from location names and representative points (for
   * example "Main Elevator 1 (Level 0)") rather than from a routing graph or a confirmed
   * source: whether it really runs, and where its doors are, is not verified.
   */
  confirmed: z.boolean(),
});
export type VenueElevator = z.infer<typeof elevatorSchema>;

/**
 * A map label for a location, as curated in the source. Zoom follows c3nav: zoom `z` means
 * 2^z screen pixels per metre. A label is shown from `minZoom`; above `maxZoom` it is only
 * shown where it does not take space from others.
 */
export const labelSchema = z.object({
  locationId: idSchema,
  levelId: idSchema,
  point: point2DSchema,
  text: z.string().min(1),
  minZoom: z.number(),
  maxZoom: z.number(),
  /** In CSS pixels. */
  fontSize: z.number().positive(),
});
export type VenueLabel = z.infer<typeof labelSchema>;

/** Map content from another source, moved into the model's frame, with its own terms. */
export const venueOverlaySchema = z.object({
  kind: z.literal('c3nav'),
  instance: z.url(),
  fetchedAt: z.iso.datetime(),
  /** Must be shown wherever the map is shown. */
  attribution: z.string().min(1),
  /** Who allowed the use of the data, when and for what. */
  permission: z.string().min(1),
});
export type VenueOverlay = z.infer<typeof venueOverlaySchema>;

export const venueSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('c3nav'),
    instance: z.url(),
    fetchedAt: z.iso.datetime(),
    /** `null` when the data license is unknown. Unknown-license data must not be redistributed. */
    license: z.string().nullable(),
    notes: z.array(z.string()),
  }),
  /**
   * Building outlines from OpenStreetMap, combined with facts recorded by hand
   * (`events/<id>/venue-facts.json`). Coordinates are metres east and north of `origin`.
   */
  z.object({
    kind: z.literal('osm'),
    fetchedAt: z.iso.datetime(),
    license: z.literal('ODbL-1.0'),
    /** Must be shown wherever the map is shown. */
    attribution: z.string().min(1),
    origin: z.object({ lat: z.number(), lon: z.number() }),
    notes: z.array(z.string()),
    /** Other sources whose layers lie on top of the outlines. Absent when there are none. */
    overlays: z.array(venueOverlaySchema).optional(),
  }),
]);
export type VenueSource = z.infer<typeof venueSourceSchema>;

/**
 * Where north is, for turning compass headings into map headings (`compassToMapHeading`).
 * Recorded by hand per event (`compass` in `events/<id>/event.json`).
 */
export const compassSchema = z.object({
  /** Bearing of the model's +y axis, degrees clockwise from true north: 0 when north-up. */
  mapBearing: z.number().min(-360).max(360),
  /** Magnetic declination at the venue, degrees east: compasses point to magnetic north. */
  declination: z.number().min(-30).max(30),
});
export type Compass = z.infer<typeof compassSchema>;

export const venueModelSchema = z.object({
  schemaVersion: z.literal(1),
  id: idSchema,
  name: z.string(),
  source: venueSourceSchema,
  levels: z.array(venueLevelSchema).min(1),
  floors: z.array(floorSchema),
  spaces: z.array(spaceSchema),
  areas: z.array(areaSchema),
  obstacles: z.array(obstacleSchema),
  lineObstacles: z.array(lineObstacleSchema),
  columns: z.array(simplePolygonFeatureSchema),
  holes: z.array(simplePolygonFeatureSchema),
  ramps: z.array(simplePolygonFeatureSchema),
  stairs: z.array(stairSchema),
  /** Absent where the source does not tell the slopes. */
  flights: z.array(flightSchema).optional(),
  pois: z.array(poiSchema),
  /** Absent in models built before elevators were added. */
  elevators: z.array(elevatorSchema).default([]),
  /** Absent in models built before labels were added. */
  labels: z.array(labelSchema).default([]),
  /** Alternative identifiers (for example Hub UUIDs) → location ID (space, area or POI). */
  aliases: z.record(z.string(), idSchema),
  /** Absent: the map is north-up and the declination is unknown (taken as 0). */
  compass: compassSchema.optional(),
});
export type VenueModel = z.infer<typeof venueModelSchema>;
