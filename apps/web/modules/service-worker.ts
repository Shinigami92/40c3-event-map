import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineNuxtModule } from 'nuxt/kit';
import { precacheList, serviceWorkerSource } from '../service-worker/build.ts';

/*
 * Writes `sw.js` into production builds (SPEC.md §17), after everything else is generated.
 * Nuxt registers modules in this directory by itself.
 * Development has no service worker: cached code would get in the way.
 */

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

export default defineNuxtModule({
  meta: { name: 'event-map-service-worker' },
  setup(_options, nuxt) {
    // `nuxt prepare` (postinstall) also closes Nitro, but builds nothing.
    if (nuxt.options.dev || nuxt.options._prepare) return;
    nuxt.hook('nitro:init', (nitro) => {
      nitro.hooks.hook('close', async () => {
        const publicDir = nitro.options.output.publicDir;
        const precache = precacheList(await listFiles(publicDir));
        const contents = new Map<string, Uint8Array>();
        for (const path of precache) {
          const file = path === '/' ? 'index.html' : path.slice(1);
          contents.set(path, await readFile(join(publicDir, file)));
        }
        const template = await readFile(
          fileURLToPath(new URL('../service-worker/sw.js', import.meta.url)),
          'utf8',
        );
        await writeFile(
          join(publicDir, 'sw.js'),
          serviceWorkerSource(template, precache, contents),
        );
      });
    });
  },
});
