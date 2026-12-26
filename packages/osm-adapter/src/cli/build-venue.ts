/**
 * Builds the venue model from cached OSM outlines, the event's venue facts and the cached
 * c3nav map, validates it, and writes the model plus per-level SVG previews.
 *
 *   pnpm venue:build --event 40c3
 *
 * With a c3nav map the hand-drawn hall details stay out, which show the same columns, stairs
 * and elevators again and are not in the released app; `--halls` adds them anyway.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { overlayC3nav } from '@event-map/c3nav-adapter';
import { readBundle } from '@event-map/c3nav-adapter/node';
import { renderLevelSvg, validateVenueModel } from '@event-map/venue-model';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import { convertOsmVenue } from '../convert.ts';
import { addHallDetails } from '../halls.ts';
import { osmBundleSchema } from '../osm.ts';
import { localProjection } from '../project.ts';
import { c3navDir, loadFacts, loadHallDetails, loadOverlay, osmFile } from './shared.ts';

const { values } = parseArgs({
  options: {
    event: { type: 'string', default: '40c3' },
    halls: { type: 'boolean', default: false },
  },
});
const config = await loadEventConfig(values.event!);
const facts = await loadFacts(config);
const paths = cachePaths(config.id);

let raw: unknown;
try {
  raw = JSON.parse(await readFile(osmFile(paths.rawDir), 'utf8'));
} catch (error) {
  throw new Error(`No OSM data cached. Run \`pnpm venue:fetch --event ${config.id}\` first.`, {
    cause: error,
  });
}
const osm = osmBundleSchema.parse(raw);
const outlines = convertOsmVenue(facts, osm, {
  venueId: config.venueId,
  ...(config.compass ? { compass: config.compass } : {}),
});
let { model } = outlines;
const { warnings } = outlines;
const overlay = await loadOverlay(config);
const halls = overlay && !values.halls ? [] : await loadHallDetails(config);
if (halls.length > 0) {
  const { toLocal } = localProjection(facts.origin);
  const nodes = new Map(osm.nodes.map((node) => [node.id, node]));
  warnings.push(
    ...addHallDetails(model, halls, (id) => {
      const node = nodes.get(id);
      return node ? toLocal(node.lat, node.lon) : null;
    }),
  );
  console.log(`hall details: ${halls.map((hall) => hall.id).join(', ')}`);
}
if (overlay) {
  const {
    bundle,
    meta,
    projection,
    warnings: stale,
  } = await readBundle(c3navDir(paths.rawDir), config.id);
  if (!projection) throw new Error('The cached c3nav map has no projection: fetch it again.');
  const result = overlayC3nav(model, bundle, projection, meta, overlay);
  model = result.model;
  warnings.push(...stale, ...result.warnings);
  console.log(`c3nav map of ${meta.fetchedAt} from ${meta.instance}`);
}
const { errors } = validateVenueModel(model);

for (const warning of warnings) console.warn(`warning: ${warning}`);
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
console.table(
  model.levels.map((level) => ({
    level: level.shortLabel,
    floors: model.floors.filter((f) => f.levelId === level.id).length,
    spaces: model.spaces.filter((s) => s.levelId === level.id).length,
    areas: model.areas.filter((a) => a.levelId === level.id).length,
    stairs: model.stairs.filter((s) => s.levelId === level.id).length,
    pois: model.pois.filter((p) => p.levelId === level.id).length,
  })),
);
console.log(
  `Wrote ${paths.venueFile} (${(json.length / 1024).toFixed(0)} KiB) and previews in ${paths.previewDir}`,
);
