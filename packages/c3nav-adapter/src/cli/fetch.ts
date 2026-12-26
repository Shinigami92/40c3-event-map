/**
 * Downloads venue data from c3nav (guest access) and the event schedule into the local cache.
 *
 *   pnpm venue:fetch --event 39c3
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchProjection, fetchRawBundle, fetchSchedule } from '../client.ts';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import { writeBundle } from '../node/cache.ts';

const { values } = parseArgs({ options: { event: { type: 'string', default: '39c3' } } });
const config = await loadEventConfig(values.event!);
const paths = cachePaths(config.id);
const source = config.venueSource;
if (source.kind !== 'c3nav') throw new Error(`event ${config.id} does not use c3nav`);

console.log(`Fetching c3nav mapdata from ${source.baseUrl} …`);
const options = { baseUrl: source.baseUrl };
const [bundle, projection] = await Promise.all([fetchRawBundle(options), fetchProjection(options)]);
await writeBundle(
  paths.rawDir,
  bundle,
  { instance: source.baseUrl, fetchedAt: new Date().toISOString() },
  projection,
);
for (const [endpoint, items] of Object.entries(bundle)) {
  console.log(`  ${endpoint.padEnd(18)} ${items.length} items`);
}

const scheduleUrl = config.schedule?.sources[0];
if (scheduleUrl) {
  console.log(`Fetching schedule from ${scheduleUrl} …`);
  const schedule = await fetchSchedule(scheduleUrl);
  await mkdir(dirname(paths.scheduleFile), { recursive: true });
  await writeFile(paths.scheduleFile, JSON.stringify(schedule));
}

console.log(`Done. Cached under ${paths.venueDir}`);
