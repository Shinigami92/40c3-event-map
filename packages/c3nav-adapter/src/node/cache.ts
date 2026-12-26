import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  mapdataEndpoints,
  rawBundleMetaSchema,
  rawLocationSchema,
  rawProjectionSchema,
  type MapdataEndpoint,
  type RawBundle,
  type RawBundleMeta,
  type RawProjection,
} from '../raw-schemas.ts';

/*
 * What was fetched from c3nav, as one file per endpoint in a folder of the local cache.
 * Node only: the import CLIs use it (`@event-map/c3nav-adapter/node`).
 */

export interface CachedBundle {
  bundle: RawBundle;
  meta: RawBundleMeta;
  /** Absent in caches fetched before the 40C3 overlay. */
  projection: RawProjection | null;
  warnings: string[];
}

export async function writeBundle(
  dir: string,
  bundle: RawBundle,
  meta: RawBundleMeta,
  projection: RawProjection,
) {
  await mkdir(dir, { recursive: true });
  for (const [endpoint, items] of Object.entries(bundle)) {
    await writeFile(join(dir, `${endpoint}.json`), JSON.stringify(items));
  }
  await writeFile(join(dir, 'projection.json'), JSON.stringify(projection));
  await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}

export async function readBundle(dir: string, eventId: string): Promise<CachedBundle> {
  const readJson = async (file: string): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(join(dir, file), 'utf8'));
    } catch (error) {
      throw new Error(
        `Cannot read ${join(dir, file)}. Run \`pnpm venue:fetch --event ${eventId}\` first.`,
        { cause: error },
      );
    }
  };
  const optional = async <T>(file: string, schema: z.ZodType<T>): Promise<T | null> => {
    const text = await readFile(join(dir, file), 'utf8').catch(() => null);
    return text === null ? null : schema.parse(JSON.parse(text));
  };

  const meta = rawBundleMetaSchema.parse(await readJson('meta.json'));
  const mapdata = Object.fromEntries(
    await Promise.all(
      (Object.keys(mapdataEndpoints) as MapdataEndpoint[]).map(async (endpoint) => [
        endpoint,
        z.array(mapdataEndpoints[endpoint]).parse(await readJson(`${endpoint}.json`)),
      ]),
    ),
  ) as Omit<RawBundle, 'locations'>;
  // Older caches have no location list; elevators are then missing until the next fetch.
  const locations = await optional('locations.json', z.array(rawLocationSchema));
  return {
    bundle: { ...mapdata, locations: locations ?? [] },
    meta,
    projection: await optional('projection.json', rawProjectionSchema),
    warnings: locations ? [] : ['no locations.json in the cache; run venue:fetch to get elevators'],
  };
}
