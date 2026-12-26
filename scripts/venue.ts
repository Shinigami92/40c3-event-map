/**
 * `pnpm venue:fetch` and `pnpm venue:build`: runs the importer for the event's venue source
 * (c3nav or OSM outlines, `events/<id>/event.json`).
 *
 *   pnpm venue:fetch --event 40c3
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const [command, ...rest] = process.argv.slice(2);
if (command !== 'fetch' && command !== 'build') {
  console.error('usage: node scripts/venue.ts fetch|build [--event <id>]');
  process.exit(2);
}
const { values } = parseArgs({
  args: rest,
  options: {
    event: { type: 'string', default: '39c3' },
    // Build only: also use the hand-drawn hall details (docs/VENUE-DATA.md, "Hall details").
    halls: { type: 'boolean', default: false },
  },
});
const event = values.event!;
if (!/^[a-z0-9-]+$/.test(event)) throw new Error(`invalid event id: ${event}`);
// Only the source kind is needed here; the adapter validates the whole file.
const config = JSON.parse(
  readFileSync(new URL(`../events/${event}/event.json`, import.meta.url), 'utf8'),
) as { venueSource: { kind: string } };
const adapter = config.venueSource.kind === 'osm' ? 'osm-adapter' : 'c3nav-adapter';
const script = command === 'fetch' ? 'fetch' : 'build-venue';
const result = spawnSync(
  'pnpm',
  [
    ...['--filter', `@event-map/${adapter}`, 'run', script, '--event', event],
    ...(values.halls ? ['--halls'] : []),
  ],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
