/**
 * Downloads the OSM outlines named in the event's venue facts, and the schedule, into the
 * local cache.
 *
 *   pnpm venue:fetch --event 40c3
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import { fetchOsmBundle } from '../osm.ts';
import { loadFacts, osmFile } from './shared.ts';

const { values } = parseArgs({ options: { event: { type: 'string', default: '40c3' } } });
const config = await loadEventConfig(values.event!);
const facts = await loadFacts(config);
const paths = cachePaths(config.id);

console.log('Fetching outlines from the OpenStreetMap API …');
const bundle = await fetchOsmBundle(facts);
await mkdir(paths.rawDir, { recursive: true });
await writeFile(osmFile(paths.rawDir), JSON.stringify(bundle));
console.log(`  ${bundle.ways.length} ways, ${bundle.nodes.length} nodes`);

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
