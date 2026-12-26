/**
 * Downloads the OSM outlines named in the event's venue facts, the c3nav map laid over them
 * (guest access) and the schedule into the local cache.
 *
 *   pnpm venue:fetch --event 40c3
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchProjection, fetchRawBundle } from '@event-map/c3nav-adapter';
import { writeBundle } from '@event-map/c3nav-adapter/node';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import { fetchOsmBundle } from '../osm.ts';
import { c3navDir, loadFacts, loadOverlay, osmFile } from './shared.ts';

const { values } = parseArgs({ options: { event: { type: 'string', default: '40c3' } } });
const config = await loadEventConfig(values.event!);
const facts = await loadFacts(config);
const paths = cachePaths(config.id);

console.log('Fetching outlines from the OpenStreetMap API …');
const bundle = await fetchOsmBundle(facts);
await mkdir(paths.rawDir, { recursive: true });
await writeFile(osmFile(paths.rawDir), JSON.stringify(bundle));
console.log(`  ${bundle.ways.length} ways, ${bundle.nodes.length} nodes`);

const overlay = await loadOverlay(config);
if (overlay) {
  console.log(`Fetching the c3nav map from ${overlay.baseUrl} …`);
  const options = { baseUrl: overlay.baseUrl };
  const [map, projection] = await Promise.all([fetchRawBundle(options), fetchProjection(options)]);
  const meta = { instance: overlay.baseUrl, fetchedAt: new Date().toISOString() };
  await writeBundle(c3navDir(paths.rawDir), map, meta, projection);
  console.log(`  ${map.areas.length} areas, ${map.pois.length} points of interest`);
}

const scheduleUrl = config.schedule?.sources[0];
if (scheduleUrl) {
  console.log(`Fetching schedule from ${scheduleUrl} …`);
  const response = await fetch(scheduleUrl, {
    headers: { 'User-Agent': 'event-map-venue-import/0.1', Accept: 'application/json' },
    signal: AbortSignal.timeout(120_000),
  });
  if (response.ok) {
    await mkdir(dirname(paths.scheduleFile), { recursive: true });
    await writeFile(paths.scheduleFile, JSON.stringify(await response.json()));
  } else {
    console.warn(`warning: schedule not available yet (HTTP ${response.status})`);
  }
}

console.log(`Done. Cached under ${paths.venueDir}`);
