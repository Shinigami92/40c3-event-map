/**
 * Downloads venue data from c3nav (guest access) and the event schedule into the local cache.
 *
 *   pnpm venue:fetch --event 39c3
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchRawBundle, fetchSchedule } from '../client.ts';
import { cachePaths, loadEventConfig } from '@event-map/venue-model/node';
import type { RawBundleMeta } from '../raw-schemas.ts';

const { values } = parseArgs({ options: { event: { type: 'string', default: '39c3' } } });
const config = await loadEventConfig(values.event!);
const paths = cachePaths(config.id);
const source = config.venueSource;
if (source.kind !== 'c3nav') throw new Error(`event ${config.id} does not use c3nav`);

console.log(`Fetching c3nav mapdata from ${source.baseUrl} …`);
const bundle = await fetchRawBundle({ baseUrl: source.baseUrl });
await mkdir(paths.rawDir, { recursive: true });
for (const [endpoint, items] of Object.entries(bundle)) {
  await writeFile(join(paths.rawDir, `${endpoint}.json`), JSON.stringify(items));
  console.log(`  ${endpoint.padEnd(18)} ${items.length} items`);
}
const meta: RawBundleMeta = {
  instance: source.baseUrl,
  fetchedAt: new Date().toISOString(),
};
await writeFile(paths.metaFile, JSON.stringify(meta, null, 2));

const scheduleUrl = config.schedule?.sources[0];
if (scheduleUrl) {
  console.log(`Fetching schedule from ${scheduleUrl} …`);
  const schedule = await fetchSchedule(scheduleUrl);
  await mkdir(dirname(paths.scheduleFile), { recursive: true });
  await writeFile(paths.scheduleFile, JSON.stringify(schedule));
}

console.log(`Done. Cached under ${paths.venueDir}`);
