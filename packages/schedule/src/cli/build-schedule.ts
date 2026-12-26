/**
 * Normalizes the cached frab schedule, places its rooms on the venue, and writes the
 * document the web app serves from its own origin.
 *
 *   pnpm schedule:build --event 39c3
 *
 * Needs `pnpm venue:fetch` and `pnpm venue:build` first. Fails on manual mapping entries
 * that point to unknown locations; unmapped rooms are only reported. With
 * `--allow-unknown-locations` (the web image) such entries are only reported too, and their
 * rooms are placed as if they had none. Does nothing for an event without `schedule`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildLocationIndex, validateVenueModel } from '@event-map/venue-model';
import { cachePaths, eventDir, loadEventConfig } from '@event-map/venue-model/node';
import { frabScheduleSchema } from '../frab.ts';
import { roomMappingFileSchema, resolveRoomLocations } from '../room-mapping.ts';
import { normalizeFrabSchedule, type MappedSchedule } from '../schedule.ts';

const { values } = parseArgs({
  options: {
    event: { type: 'string', default: '39c3' },
    'allow-unknown-locations': { type: 'boolean', default: false },
  },
});
const config = await loadEventConfig(values.event!);
if (!config.schedule) {
  console.log(`${config.id} has no schedule in event.json, nothing to build.`);
  process.exit(0);
}
const paths = cachePaths(config.id);

const readJson = async (file: string, hint: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${file}. ${hint}`, { cause: error });
  }
};

const frab = frabScheduleSchema.parse(
  await readJson(paths.scheduleFile, `Run \`pnpm venue:fetch --event ${config.id}\` first.`),
);
const { schedule, warnings } = normalizeFrabSchedule(frab);

const { model, errors: modelErrors } = validateVenueModel(
  await readJson(paths.venueFile, `Run \`pnpm venue:build --event ${config.id}\` first.`),
);
if (modelErrors.length > 0) throw new Error(`venue model has ${modelErrors.length} errors`);
const locations = buildLocationIndex(model);

const mappingFile = config.schedule.roomMapping;
const manual = mappingFile
  ? roomMappingFileSchema.parse(
      await readJson(join(eventDir(config.id), mappingFile), 'Check `schedule.roomMapping`.'),
    )
  : undefined;
const mapping = resolveRoomLocations(schedule.rooms, locations, manual);

for (const warning of [...warnings, ...mapping.warnings]) console.warn(`warning: ${warning}`);

const eventsPerRoom = new Map<string, number>();
for (const event of schedule.events) {
  eventsPerRoom.set(event.roomGuid, (eventsPerRoom.get(event.roomGuid) ?? 0) + 1);
}
const byVia = { manual: 0, room: 0, assembly: 0, unmapped: 0 };
for (const event of schedule.events) {
  byVia[mapping.roomLocations[event.roomGuid]?.via ?? 'unmapped']++;
}
const total = schedule.events.length;
const percent = (n: number) => `${((n / Math.max(total, 1)) * 100).toFixed(0)}%`;
console.log(`schedule ${schedule.acronym}, version ${schedule.version.slice(0, 60)}…`);
console.log(`${total} events in ${schedule.rooms.length} rooms over ${schedule.days.length} days`);
console.table(
  Object.fromEntries(
    Object.entries(byVia).map(([via, n]) => [via, { events: n, share: percent(n) }]),
  ),
);
const unmappedWithEvents = mapping.unmapped.filter((room) => eventsPerRoom.get(room.guid));
if (unmappedWithEvents.length > 0) {
  console.warn('Unmapped rooms with events (add reviewed entries to the mapping file):');
  for (const room of unmappedWithEvents) {
    console.warn(`  ${room.guid}  ${room.name} (${eventsPerRoom.get(room.guid)} events)`);
  }
}

if (mapping.errors.length > 0) {
  for (const error of mapping.errors) console.error(`error: ${error}`);
  if (!values['allow-unknown-locations']) process.exit(1);
}

const output: MappedSchedule = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  ...schedule,
  roomLocations: mapping.roomLocations,
};
const json = JSON.stringify(output);
await mkdir(dirname(paths.webScheduleFile), { recursive: true });
await writeFile(paths.webScheduleFile, json);
console.log(`Wrote ${paths.webScheduleFile} (${(json.length / 1024).toFixed(0)} KiB)`);
