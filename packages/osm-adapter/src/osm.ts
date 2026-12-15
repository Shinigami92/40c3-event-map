import { z } from 'zod';
import type { VenueFacts } from './facts.ts';

/*
 * The few OpenStreetMap elements a venue needs, from the main API (not Overpass: two plain
 * requests by ID, no query server). OSM data is © OpenStreetMap contributors, ODbL 1.0.
 */

const API = 'https://api.openstreetmap.org/api/0.6';
const USER_AGENT = 'event-map-venue-import/0.1';

export const osmNodeSchema = z.object({
  type: z.literal('node'),
  id: z.number(),
  lat: z.number(),
  lon: z.number(),
  tags: z.record(z.string(), z.string()).optional(),
});
export const osmWaySchema = z.object({
  type: z.literal('way'),
  id: z.number(),
  nodes: z.array(z.number()).min(2),
  tags: z.record(z.string(), z.string()).optional(),
});
export const osmBundleSchema = z.object({
  fetchedAt: z.iso.datetime(),
  nodes: z.array(osmNodeSchema),
  ways: z.array(osmWaySchema),
});
export type OsmNode = z.infer<typeof osmNodeSchema>;
export type OsmWay = z.infer<typeof osmWaySchema>;
export type OsmBundle = z.infer<typeof osmBundleSchema>;

async function getElements(path: string): Promise<unknown[]> {
  const response = await fetch(`${API}/${path}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`GET ${path} failed: HTTP ${response.status}`);
  const body = z.object({ elements: z.array(z.unknown()) }).parse(await response.json());
  return body.elements;
}

/** Fetches the ways the facts name, their nodes and the entrance nodes. */
export async function fetchOsmBundle(facts: VenueFacts): Promise<OsmBundle> {
  const wayIds = [...new Set([...facts.halls, ...facts.connectors].map((f) => f.osmWay))];
  const ways = z.array(osmWaySchema).parse(await getElements(`ways.json?ways=${wayIds.join(',')}`));
  const nodeIds = [
    ...new Set([...ways.flatMap((way) => way.nodes), ...facts.entrances.map((e) => e.osmNode)]),
  ];
  const nodes: OsmNode[] = [];
  // The API limits how many IDs one request may name.
  for (let i = 0; i < nodeIds.length; i += 400) {
    const ids = nodeIds.slice(i, i + 400).join(',');
    nodes.push(...z.array(osmNodeSchema).parse(await getElements(`nodes.json?nodes=${ids}`)));
  }
  return { fetchedAt: new Date().toISOString(), nodes, ways };
}
