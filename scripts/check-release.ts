/**
 * Fails when a build that is about to be deployed contains development code
 * (docs/HARDENING.md, "Release checks"):
 *
 * - the web app with the simulator (`EVENT_MAP_SIMULATOR=1`), which sends positions
 *   unencrypted to a `dev-auth` server, or with the field recorder (development builds);
 * - the server built with `dev-auth`, which lets anyone create identities.
 *
 * And when the web app contains the HPKE library's own X25519 in JavaScript: the app must
 * do X25519 only in the browser's Web Crypto (docs/CRYPTOGRAPHY.md, "The HPKE library").
 *
 *   node scripts/check-release.ts --web apps/web/.output/public --server target/release/event-map-server
 *
 * Both are recognized by strings that only their development code contains. CI runs this on
 * the production builds; run it on whatever is deployed, too.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

interface Marker {
  text: string;
  meaning: string;
}

const JS_X25519 =
  "the HPKE library's X25519 in JavaScript (only Web Crypto may do X25519: the import of " +
  '@hpke/core or @hpke/common changed)';

/** In the web build: the simulator, the field recorder, X25519 in JavaScript. */
export const WEB_MARKERS: readonly Marker[] = [
  {
    text: 'dev-unencrypted-v1',
    meaning: 'the unencrypted development payload (simulator build, EVENT_MAP_SIMULATOR=1)',
  },
  { text: '/dev/identities', meaning: 'the dev-auth sign-in (simulator build)' },
  {
    text: 'event-map/field-log/v1',
    meaning: 'the field recorder, which records real coordinates (development build)',
  },
  // Both are in @hpke/common's curve code and nowhere in the suite the app uses: an error
  // text, and a property name that minifiers keep.
  { text: 'invalid private or public key received', meaning: JS_X25519 },
  { text: 'adjustScalarBytes', meaning: JS_X25519 },
];

/** In the server binary: the `dev-auth` feature. */
export const SERVER_MARKERS: readonly Marker[] = [
  { text: '/dev/identities', meaning: 'the dev-auth routes (built with --features dev-auth)' },
  { text: 'dev-auth is enabled', meaning: 'the dev-auth warning (built with --features dev-auth)' },
];

export function findMarkers(content: Buffer, markers: readonly Marker[]): Marker[] {
  return markers.filter((marker) => content.includes(marker.text));
}

async function* files(directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

/** Problems found, one line each; empty when the builds are clean. */
export async function checkRelease(options: { web?: string; server?: string }): Promise<string[]> {
  const problems: string[] = [];
  if (options.web) {
    for await (const path of files(options.web)) {
      for (const marker of findMarkers(await readFile(path), WEB_MARKERS)) {
        problems.push(`${relative(options.web, path)}: contains ${marker.meaning}`);
      }
    }
  }
  if (options.server) {
    for (const marker of findMarkers(await readFile(options.server), SERVER_MARKERS)) {
      problems.push(`${options.server}: contains ${marker.meaning}`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { web: { type: 'string' }, server: { type: 'string' } },
  });
  if (!values.web && !values.server) {
    console.error('Usage: node scripts/check-release.ts [--web <dir>] [--server <binary>]');
    process.exit(2);
  }
  const problems = await checkRelease(values);
  if (problems.length) {
    console.error('Code in a release build that must not be there. Do not deploy it:');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log('No development code and no X25519 in JavaScript found.');
}
