import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineNuxtModule } from 'nuxt/kit';
import {
  contentSecurityPolicy,
  inlineScriptHashes,
  securityHeaders,
  withMetaPolicy,
} from '../security-headers/policy.ts';

/*
 * After the pages are generated: allows their inline scripts by hash, puts the policy into
 * each page as a meta tag, and writes the headers the host must send to
 * `.output/security-headers.json` (not served). `pnpm preview:web` sends them.
 *
 * Runs on `prerender:done`, before Nitro closes, so that the service worker (written on
 * close) precaches the pages with the policy in them.
 */

export const HEADERS_FILE = 'security-headers.json';

export default defineNuxtModule({
  meta: { name: 'event-map-security-headers' },
  setup(_options, nuxt) {
    if (nuxt.options.dev || nuxt.options._prepare) return;
    nuxt.hook('nitro:init', (nitro) => {
      nitro.hooks.hook('prerender:done', async () => {
        const publicDir = nitro.options.output.publicDir;
        const pages = (await readdir(publicDir)).filter((name) => name.endsWith('.html'));
        if (!pages.length) throw new Error(`No pages in ${publicDir} to protect.`);
        const html = new Map<string, string>();
        for (const page of pages) html.set(page, await readFile(join(publicDir, page), 'utf8'));
        const hashes = [...new Set([...html.values()].flatMap(inlineScriptHashes))];
        const meta = contentSecurityPolicy(hashes, true);
        for (const [page, source] of html) {
          await writeFile(join(publicDir, page), withMetaPolicy(source, meta));
        }
        await writeFile(
          join(nitro.options.output.dir, HEADERS_FILE),
          `${JSON.stringify(securityHeaders(hashes), null, 2)}\n`,
        );
      });
    });
  },
});
