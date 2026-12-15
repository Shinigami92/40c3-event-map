import { venueModelSchema, type VenueModel } from './schema.ts';

export interface ValidationResult {
  model: VenueModel;
  errors: string[];
}

/**
 * Parses a venue model and checks referential integrity that the schema alone cannot express.
 * Throws if the structure is invalid; returns integrity errors for the caller to report.
 */
export function validateVenueModel(input: unknown): ValidationResult {
  const model = venueModelSchema.parse(input);
  const errors: string[] = [];

  const levelIds = new Set(model.levels.map((level) => level.id));
  const duplicateLevels = model.levels.length - levelIds.size;
  if (duplicateLevels > 0) errors.push(`${duplicateLevels} duplicate level id(s)`);

  for (const level of model.levels) {
    if (level.onTopOf !== undefined && !levelIds.has(level.onTopOf)) {
      errors.push(`level ${level.id}: onTopOf references unknown level ${level.onTopOf}`);
    }
  }

  const featureGroups = {
    floors: model.floors,
    spaces: model.spaces,
    areas: model.areas,
    obstacles: model.obstacles,
    lineObstacles: model.lineObstacles,
    columns: model.columns,
    holes: model.holes,
    ramps: model.ramps,
    stairs: model.stairs,
    pois: model.pois,
  };

  const allIds = new Set<string>();
  for (const [group, features] of Object.entries(featureGroups)) {
    for (const feature of features) {
      if (!levelIds.has(feature.levelId)) {
        errors.push(`${group} ${feature.id}: unknown level ${feature.levelId}`);
      }
      if (allIds.has(feature.id)) errors.push(`${group} ${feature.id}: duplicate id`);
      allIds.add(feature.id);
    }
  }

  const spaceIds = new Set(model.spaces.map((space) => space.id));
  for (const feature of [...model.areas, ...model.pois]) {
    if (feature.spaceId !== undefined && !spaceIds.has(feature.spaceId)) {
      errors.push(`${feature.id}: unknown space ${feature.spaceId}`);
    }
  }

  const locationIds = new Set([
    ...spaceIds,
    ...model.areas.map((a) => a.id),
    ...model.pois.map((p) => p.id),
  ]);
  for (const [alias, target] of Object.entries(model.aliases)) {
    if (!locationIds.has(target)) errors.push(`alias ${alias}: unknown location ${target}`);
  }

  return { model, errors };
}
