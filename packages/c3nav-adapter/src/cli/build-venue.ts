/**
 * Converts cached c3nav data into the generic venue model, validates it,
 * and writes the model plus per-level SVG previews.
 *
 *   pnpm venue:build --event 39c3
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { renderLevelSvg, validateVenueModel } from '@event-map/venue-model';
import { convertC3navBundle } from '../convert.ts';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import { readBundle } from '../node/cache.ts';

const { values } = parseArgs({ options: { event: { type: 'string', default: '39c3' } } });
const config = await loadEventConfig(values.event!);
const paths = cachePaths(config.id);

const cached = await readBundle(paths.rawDir, config.id);
const { model, warnings } = convertC3navBundle(cached.bundle, cached.meta, {
  venueId: config.venueId,
  venueName: config.name,
  ...(config.compass ? { compass: config.compass } : {}),
});
const { errors } = validateVenueModel(model);

for (const warning of [...cached.warnings, ...warnings]) console.warn(`warning: ${warning}`);
if (errors.length > 0) {
  for (const error of errors.slice(0, 50)) console.error(`error: ${error}`);
  console.error(`${errors.length} integrity error(s); venue model not written.`);
  process.exit(1);
}

const json = JSON.stringify(model);
for (const file of [paths.venueFile, paths.webVenueFile]) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, json);
}

await mkdir(paths.previewDir, { recursive: true });
for (const level of model.levels) {
  await writeFile(
    join(paths.previewDir, `level_${level.shortLabel}.svg`),
    renderLevelSvg(model, level.id),
  );
}

const count = (items: { levelId: string }[], levelId: string) =>
  items.filter((i) => i.levelId === levelId).length;
console.table(
  model.levels.map((level) => ({
    level: level.shortLabel,
    kind: level.kind,
    altitude: level.baseAltitude,
    floors: count(model.floors, level.id),
    areas: count(model.areas, level.id),
    obstacles: count(model.obstacles, level.id),
    stairs: count(model.stairs, level.id),
    pois: count(model.pois, level.id),
  })),
);
console.log(`aliases: ${Object.keys(model.aliases).length}`);
console.log(
  `Wrote ${paths.venueFile} (${(json.length / 1024).toFixed(0)} KiB) and previews in ${paths.previewDir}`,
);
