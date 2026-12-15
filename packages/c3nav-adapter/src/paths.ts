import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { eventConfigSchema, type EventConfig } from '@event-map/venue-model';

/** Repository root, resolved from this file's location (packages/c3nav-adapter/src). */
export const repoRoot = resolve(import.meta.dirname, '../../..');

/**
 * Local cache for downloaded data. Gitignored: the c3nav data license is unknown,
 * so raw data and generated models must never be committed.
 */
export const cachePaths = (eventId: string) => {
  const venueDir = join(repoRoot, '.cache', 'venue-data', eventId);
  return {
    venueDir,
    rawDir: join(venueDir, 'raw'),
    metaFile: join(venueDir, 'raw', 'meta.json'),
    venueFile: join(venueDir, 'venue.json'),
    previewDir: join(venueDir, 'preview'),
    scheduleFile: join(repoRoot, '.cache', 'schedule', eventId, 'schedule.json'),
    /** Served by the web app in development (also gitignored). */
    webVenueFile: join(repoRoot, 'apps', 'web', 'public', 'generated', `venue-${eventId}.json`),
  };
};

export async function loadEventConfig(eventId: string): Promise<EventConfig> {
  if (!/^[a-z0-9-]+$/.test(eventId)) throw new Error(`invalid event id: ${eventId}`);
  const file = join(repoRoot, 'events', eventId, 'event.json');
  return eventConfigSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}
