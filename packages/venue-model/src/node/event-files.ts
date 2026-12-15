import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { eventConfigSchema, type EventConfig } from '../event-config.ts';

/*
 * Node-only helpers for the import CLIs. Not exported from the package root, because the
 * root is also used in the browser.
 */

/** Repository root, resolved from this file's location (packages/venue-model/src/node). */
export const repoRoot = resolve(import.meta.dirname, '../../../..');

export const eventDir = (eventId: string) => {
  if (!/^[a-z0-9-]+$/.test(eventId)) throw new Error(`invalid event id: ${eventId}`);
  return join(repoRoot, 'events', eventId);
};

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
    webScheduleFile: join(
      repoRoot,
      'apps',
      'web',
      'public',
      'generated',
      `schedule-${eventId}.json`,
    ),
  };
};

export async function loadEventConfig(eventId: string): Promise<EventConfig> {
  const file = join(eventDir(eventId), 'event.json');
  return eventConfigSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}
