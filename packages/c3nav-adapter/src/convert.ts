import type {
  Compass,
  LineString,
  Point2D,
  Polygon,
  VenueLevel,
  VenueModel,
  VenuePolygonFeature,
} from '@event-map/venue-model';
import { deriveElevators } from './elevators.ts';
import type { RawBundle, RawBundleMeta } from './raw-schemas.ts';
import { synthesizeFloors, type SyntheticFloorOptions } from './synthetic-floors.ts';

export interface ConvertOptions {
  venueId: string;
  venueName: string;
  syntheticFloors?: SyntheticFloorOptions;
  /** Where north is on this map (the event's `compass`); c3nav does not say. */
  compass?: Compass;
}

export interface ConvertResult {
  model: VenueModel;
  /** Non-fatal issues: skipped features, unknown geometry types, etc. */
  warnings: string[];
}

/** c3nav locations (levels, spaces, areas, POIs) share one ID space. */
const locationId = (id: number) => `c3nav:${id}`;
const levelId = (id: number) => `c3nav:level:${id}`;

function asPolygon(geometry: unknown): Polygon | undefined {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  if (g?.type !== 'Polygon') return undefined;
  const rings = (g.coordinates as Point2D[][]).map((ring) => {
    // GeoJSON rings repeat the first point at the end; our rings are implicitly closed.
    const [first, last] = [ring[0], ring.at(-1)];
    return first && last && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
  });
  return rings.every((ring) => ring.length >= 3) ? rings : undefined;
}

function asLine(geometry: unknown): LineString | undefined {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  return g?.type === 'LineString' ? (g.coordinates as LineString) : undefined;
}

function asPoint(geometry: unknown): Point2D | undefined {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  return g?.type === 'Point' ? (g.coordinates as Point2D) : undefined;
}

/** c3nav's automatic titles for unnamed locations (for example "Area 3450") are not names. */
export const isPlaceholderTitle = (title: string | null | undefined) =>
  !!title && /^(Area|Space|POI) \d+$/.test(title.trim());
const realTitle = (title: string | null | undefined) =>
  isPlaceholderTitle(title) ? undefined : title;

const optional = <K extends string, V>(key: K, value: V | null | undefined) =>
  (value === null || value === undefined || value === '' ? {} : { [key]: value }) as Partial<
    Record<K, V>
  >;

export function convertC3navBundle(
  raw: RawBundle,
  meta: RawBundleMeta,
  options: ConvertOptions,
): ConvertResult {
  const warnings: string[] = [];
  const skipped = new Map<string, number>();
  const skip = (what: string) => skipped.set(what, (skipped.get(what) ?? 0) + 1);

  const groupTitles = new Map(raw.locationgroups.map((g) => [g.id, g.title ?? `group-${g.id}`]));
  const groupsOf = (ids: number[]) => ids.map((id) => groupTitles.get(id) ?? `group-${id}`);

  const levels: VenueLevel[] = raw.levels
    .map((level): VenueLevel => ({
      id: levelId(level.id),
      shortLabel: level.short_label,
      name: level.title ?? level.short_label,
      baseAltitude: level.base_altitude,
      defaultHeight: level.default_height,
      kind: level.on_top_of === null ? 'floor' : 'intermediate',
      ...optional('onTopOf', level.on_top_of === null ? null : levelId(level.on_top_of)),
      order: level.base_altitude,
    }))
    .sort((a, b) => a.order - b.order);

  const spaceLevel = new Map(raw.spaces.map((space) => [space.id, levelId(space.level)]));
  const levelOfSpace = (spaceId: number, what: string) => {
    const level = spaceLevel.get(spaceId);
    if (level === undefined) skip(`${what} in unknown space`);
    return level;
  };
  // Features in outdoor spaces must not shape the (indoor) synthetic floor outlines.
  const outsideSpaces = new Set(
    raw.spaces.filter((space) => space.outside).map((space) => space.id),
  );
  const outdoorFeatureIds = new Set<string>();
  const markOutdoor = <T extends { id: string }>(spaceId: number, features: T[]) => {
    if (outsideSpaces.has(spaceId))
      for (const feature of features) outdoorFeatureIds.add(feature.id);
    return features;
  };

  const spaces = raw.spaces.map((space) => {
    const polygon = asPolygon(space.geometry);
    if (!polygon) skip('space geometry (restricted or unsupported)');
    return {
      id: locationId(space.id),
      levelId: levelId(space.level),
      outside: space.outside,
      ...optional('name', space.title),
      ...optional('slug', space.effective_slug ?? space.slug),
      ...optional('polygon', polygon),
    };
  });

  const areas = raw.areas.flatMap((area) => {
    const level = levelOfSpace(area.space, 'area');
    const polygon = asPolygon(area.geometry);
    if (!polygon) skip('area without polygon geometry');
    if (!level || !polygon) return [];
    return markOutdoor(area.space, [
      {
        id: locationId(area.id),
        levelId: level,
        spaceId: locationId(area.space),
        groups: groupsOf(area.groups),
        polygon,
        ...optional('name', realTitle(area.title)),
        ...optional('slug', area.effective_slug ?? area.slug),
      },
    ]);
  });

  const pois = raw.pois.flatMap((poi) => {
    const level = levelOfSpace(poi.space, 'poi');
    const position = asPoint(poi.geometry);
    if (!position) skip('poi without point geometry');
    if (!level || !position) return [];
    return markOutdoor(poi.space, [
      {
        id: locationId(poi.id),
        levelId: level,
        spaceId: locationId(poi.space),
        groups: groupsOf(poi.groups),
        position,
        ...optional('name', realTitle(poi.title)),
        ...optional('slug', poi.effective_slug ?? poi.slug),
      },
    ]);
  });

  const obstacles = raw.obstacles.flatMap((obstacle) => {
    const level = levelOfSpace(obstacle.space, 'obstacle');
    const polygon = asPolygon(obstacle.geometry);
    if (!polygon) skip('obstacle without polygon geometry');
    if (!level || !polygon) return [];
    return markOutdoor(obstacle.space, [
      {
        id: `c3nav:obstacle:${obstacle.id}`,
        levelId: level,
        polygon,
        altitude: obstacle.altitude,
        height: obstacle.height,
      },
    ]);
  });

  const lineObstacles = raw.lineobstacles.flatMap((obstacle) => {
    const level = levelOfSpace(obstacle.space, 'line obstacle');
    const line = asLine(obstacle.geometry);
    if (!line) skip('line obstacle without line geometry');
    if (!level || !line || obstacle.width <= 0) return [];
    return markOutdoor(obstacle.space, [
      {
        id: `c3nav:lineobstacle:${obstacle.id}`,
        levelId: level,
        line,
        width: obstacle.width,
        altitude: obstacle.altitude,
        height: obstacle.height,
      },
    ]);
  });

  const polygonFeatures = (kind: 'column' | 'hole' | 'ramp', items: RawBundle['columns']) =>
    items.flatMap((item, index): VenuePolygonFeature[] => {
      const level = levelOfSpace(item.space, kind);
      const polygon = asPolygon(item.geometry);
      if (!polygon) skip(`${kind} without polygon geometry`);
      if (!level || !polygon) return [];
      // Holes have no ID in the c3nav API; fall back to the list index.
      return markOutdoor(item.space, [
        { id: `c3nav:${kind}:${item.id ?? `i${index}`}`, levelId: level, polygon },
      ]);
    });

  const columns = polygonFeatures('column', raw.columns);
  const holes = polygonFeatures('hole', raw.holes);
  const ramps = polygonFeatures('ramp', raw.ramps);

  const stairs = raw.stairs.flatMap((stair, index) => {
    const level = levelOfSpace(stair.space, 'stair');
    const line = asLine(stair.geometry);
    if (!line) skip('stair without line geometry');
    if (!level || !line) return [];
    return markOutdoor(stair.space, [
      { id: `c3nav:stair:${stair.id ?? `i${index}`}`, levelId: level, line },
    ]);
  });

  // Floors: use real space geometry where available, otherwise synthesize outlines per level.
  const floors: VenueModel['floors'] = [];
  for (const level of levels) {
    const realSpaces = spaces.filter((s) => s.levelId === level.id && s.polygon && !s.outside);
    if (realSpaces.length > 0) {
      for (const space of realSpaces) {
        floors.push({
          id: `floor:${space.id}`,
          levelId: level.id,
          polygon: space.polygon!,
          synthetic: false,
        });
      }
      continue;
    }
    const onLevel = <T extends { id: string; levelId: string }>(items: T[]) =>
      items.filter((i) => i.levelId === level.id && !outdoorFeatureIds.has(i.id));
    const paths: Point2D[][] = [
      ...onLevel(areas).map((a) => a.polygon[0]!),
      ...onLevel(obstacles).map((o) => o.polygon[0]!),
      ...onLevel(columns).map((c) => c.polygon[0]!),
      ...onLevel(ramps).map((r) => r.polygon[0]!),
      ...onLevel(holes).map((h) => h.polygon[0]!),
      ...onLevel(stairs).map((s) => s.line),
      ...onLevel(lineObstacles).map((o) => o.line),
      ...onLevel(pois).map((p) => [p.position]),
    ];
    synthesizeFloors(paths, options.syntheticFloors).forEach((polygon, index) => {
      floors.push({
        id: `floor:${level.id}:synthetic:${index}`,
        levelId: level.id,
        polygon,
        synthetic: true,
      });
    });
  }

  const locationIds = new Set([...spaces, ...areas, ...pois].map((l) => l.id));
  const aliases: Record<string, string> = {};
  for (const redirect of raw.locationredirects) {
    const target = locationId(redirect.target);
    if (locationIds.has(target)) aliases[redirect.slug] = target;
    else skip('redirect to a location that is not part of the model');
  }

  const elevators = deriveElevators(raw.locations, levels, levelId, locationId);

  // Labels as c3nav curates them (which locations, from which zoom, how large).
  const knownLevels = new Set(levels.map((l) => l.id));
  const labels: VenueModel['labels'] = raw.locations.flatMap((location) => {
    const settings = location.effective_label_settings;
    const id = locationId(location.id);
    if (!settings || !location.point || !locationIds.has(id)) return [];
    const text = (location.label_override ?? realTitle(location.title) ?? '').trim();
    const level = levelId(location.point[0]);
    if (!text || !knownLevels.has(level)) return [];
    return [
      {
        locationId: id,
        levelId: level,
        point: [location.point[1], location.point[2]] as Point2D,
        text,
        // c3nav's defaults when a bound is missing.
        minZoom: settings.min_zoom ?? -10,
        maxZoom: settings.max_zoom ?? 10,
        fontSize: settings.font_size,
      },
    ];
  });

  for (const [what, count] of skipped) warnings.push(`skipped ${count}× ${what}`);

  const hasSynthetic = floors.some((f) => f.synthetic);
  const model: VenueModel = {
    schemaVersion: 1,
    id: options.venueId,
    name: options.venueName,
    source: {
      kind: 'c3nav',
      instance: meta.instance,
      fetchedAt: meta.fetchedAt,
      license: null,
      notes: [
        'Data license unknown: do not redistribute or commit this file.',
        ...(elevators.length > 0
          ? [
              'Elevators are inferred from the public location list (elevator spaces at the same place on several floors) and are unconfirmed.',
            ]
          : []),
        ...(hasSynthetic
          ? [
              'Building, space and door geometry is restricted in c3nav. Floors flagged `synthetic` are approximations derived from public features; there are no walls.',
            ]
          : []),
      ],
    },
    levels,
    floors,
    spaces,
    areas,
    obstacles,
    lineObstacles,
    columns,
    holes,
    ramps,
    stairs,
    pois,
    elevators,
    labels,
    aliases,
    ...(options.compass ? { compass: options.compass } : {}),
  };
  return { model, warnings };
}
