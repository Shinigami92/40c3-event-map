import { z } from 'zod';
import {
  mapdataEndpoints,
  rawLocationSchema,
  rawProjectionSchema,
  type MapdataEndpoint,
  type RawBundle,
  type RawLocation,
  type RawProjection,
} from './raw-schemas.ts';

const USER_AGENT = 'event-map-venue-import/0.1';

/** Endpoints whose list responses only contain geometry when `?geometry=true` is passed. */
const GEOMETRY_ENDPOINTS = new Set<MapdataEndpoint>([
  'spaces',
  'areas',
  'pois',
  'obstacles',
  'lineobstacles',
  'columns',
  'holes',
  'ramps',
  'stairs',
]);

export interface FetchOptions {
  /** c3nav instance base URL, for example `https://39c3.c3nav.de`. */
  baseUrl: string;
  /** API key; `anonymous` is c3nav's documented guest access. */
  apiKey?: string;
  retries?: number;
  timeoutMs?: number;
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  retries: number,
  timeoutMs: number,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) return (await response.json()) as unknown;
      // Retry only server errors; client errors (401/403/404) will not fix themselves.
      if (response.status < 500 || attempt >= retries) {
        throw new Error(`GET ${url} failed: HTTP ${response.status}`);
      }
    } catch (error) {
      if (attempt >= retries || (error instanceof Error && error.message.includes('HTTP 4')))
        throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

export async function fetchMapdataEndpoint<K extends MapdataEndpoint>(
  endpoint: K,
  options: FetchOptions,
): Promise<RawBundle[K]> {
  const url = new URL(`/api/v2/mapdata/${endpoint}/`, options.baseUrl);
  if (GEOMETRY_ENDPOINTS.has(endpoint)) url.searchParams.set('geometry', 'true');

  const json = await fetchJson(
    url.toString(),
    {
      'X-API-Key': options.apiKey ?? 'anonymous',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    options.retries ?? 3,
    options.timeoutMs ?? 120_000,
  );
  return z.array(mapdataEndpoints[endpoint]).parse(json) as RawBundle[K];
}

/** The public location list (slim): titles, icons and representative points. */
export async function fetchLocations(options: FetchOptions): Promise<RawLocation[]> {
  const url = new URL('/api/v2/map/locations/', options.baseUrl);
  const json = await fetchJson(
    url.toString(),
    {
      'X-API-Key': options.apiKey ?? 'anonymous',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    options.retries ?? 3,
    options.timeoutMs ?? 120_000,
  );
  return z.array(rawLocationSchema).parse(json);
}

/** How the map lies on the globe, as far as the instance says. */
export async function fetchProjection(options: FetchOptions): Promise<RawProjection> {
  const url = new URL('/api/v2/map/projection/', options.baseUrl);
  const json = await fetchJson(
    url.toString(),
    {
      'X-API-Key': options.apiKey ?? 'anonymous',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    options.retries ?? 3,
    options.timeoutMs ?? 120_000,
  );
  return rawProjectionSchema.parse(json);
}

export async function fetchRawBundle(options: FetchOptions): Promise<RawBundle> {
  const [entries, locations] = await Promise.all([
    Promise.all(
      (Object.keys(mapdataEndpoints) as MapdataEndpoint[]).map(
        async (endpoint) => [endpoint, await fetchMapdataEndpoint(endpoint, options)] as const,
      ),
    ),
    fetchLocations(options),
  ]);
  return { ...(Object.fromEntries(entries) as Omit<RawBundle, 'locations'>), locations };
}

export async function fetchSchedule(url: string, timeoutMs = 120_000): Promise<unknown> {
  return fetchJson(url, { 'User-Agent': USER_AGENT, Accept: 'application/json' }, 3, timeoutMs);
}
