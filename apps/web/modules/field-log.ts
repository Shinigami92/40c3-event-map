import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createError, defineEventHandler, getQuery, readRawBody } from 'h3';
import { addDevServerHandler, defineNuxtModule } from 'nuxt/kit';
import { FORMAT, isSessionId } from '../field/log.ts';

/*
 * `nuxt dev` only: `POST /__field-log?id=<session>` stores a field log from the phone in
 * `.cache/field-logs/` of the repository (gitignored). The logs hold real coordinates and
 * never leave the development machine. Builds have neither this route nor the recorder.
 */

const MAX_BYTES = 64 * 1024 * 1024;

export default defineNuxtModule({
  meta: { name: 'event-map-field-log' },
  setup(_options, nuxt) {
    if (!nuxt.options.dev) return;
    const directory = resolve(nuxt.options.rootDir, '../../.cache/field-logs');
    addDevServerHandler({
      route: '/__field-log',
      handler: defineEventHandler(async (event) => {
        if (event.method !== 'POST') throw createError({ statusCode: 405 });
        const id = String(getQuery(event)['id'] ?? '');
        if (!isSessionId(id)) throw createError({ statusCode: 400, statusMessage: 'bad id' });
        const length = Number(event.node.req.headers['content-length'] ?? 0);
        if (length > MAX_BYTES) throw createError({ statusCode: 413 });
        const body = await readRawBody(event, 'utf8');
        if (!body || body.length > MAX_BYTES) throw createError({ statusCode: 413 });
        let log: { format?: unknown };
        try {
          log = JSON.parse(body) as { format?: unknown };
        } catch {
          throw createError({ statusCode: 400, statusMessage: 'not JSON' });
        }
        if (log.format !== FORMAT) throw createError({ statusCode: 400, statusMessage: 'format' });
        await mkdir(directory, { recursive: true });
        const path = join(directory, `${id}.json`);
        await writeFile(path, body);
        console.info(`[field-log] saved ${path} (${Math.round(body.length / 1024)} KiB)`);
        return { saved: `.cache/field-logs/${id}.json` };
      }),
    });
  },
});
