import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventConfig } from '@event-map/venue-model';
import { eventDir } from '@event-map/venue-model/node';
import { venueFactsSchema, type VenueFacts } from '../facts.ts';

export async function loadFacts(config: EventConfig): Promise<VenueFacts> {
  if (config.venueSource.kind !== 'osm') {
    throw new Error(
      `event ${config.id} does not use OSM outlines (venueSource ${config.venueSource.kind})`,
    );
  }
  const file = join(eventDir(config.id), config.venueSource.facts);
  return venueFactsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
}

export const osmFile = (rawDir: string) => join(rawDir, 'osm.json');
