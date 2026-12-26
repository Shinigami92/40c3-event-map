import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { c3navOverlaySchema, type C3navOverlay } from '@event-map/c3nav-adapter';
import type { EventConfig } from '@event-map/venue-model';
import { eventDir } from '@event-map/venue-model/node';
import { venueFactsSchema, type VenueFacts } from '../facts.ts';
import { hallDetailsSchema, type HallDetails } from '../halls.ts';

export async function loadFacts(config: EventConfig): Promise<VenueFacts> {
  if (config.venueSource.kind !== 'osm') {
    throw new Error(
      `event ${config.id} does not use OSM outlines (venueSource ${config.venueSource.kind})`,
    );
  }
  const file = join(eventDir(config.id), config.venueSource.facts);
  return venueFactsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

/** What c3nav knows laid over the outlines (`venueSource.c3nav`), if the event wants that. */
export async function loadOverlay(config: EventConfig): Promise<C3navOverlay | null> {
  if (config.venueSource.kind !== 'osm' || !config.venueSource.c3nav) return null;
  const file = join(eventDir(config.id), config.venueSource.c3nav);
  return c3navOverlaySchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

/** Hand-drawn hall details (`events/<id>/halls/*.json`), if there are any. */
export async function loadHallDetails(config: EventConfig): Promise<HallDetails[]> {
  const dir = join(eventDir(config.id), 'halls');
  let files: string[];
  try {
    files = (await readdir(dir)).filter((file) => file.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return Promise.all(
    files.map(async (file) =>
      hallDetailsSchema.parse(JSON.parse(await readFile(join(dir, file), 'utf8'))),
    ),
  );
}

export const osmFile = (rawDir: string) => join(rawDir, 'osm.json');
export const c3navDir = (rawDir: string) => join(rawDir, 'c3nav');
