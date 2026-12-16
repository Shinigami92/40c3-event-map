/**
 * Serves the production build (`apps/web/.output/public`) like a static host would, with
 * `/api` passed to the local server (HTTP and WebSocket). For trying the service worker,
 * offline use and installing, which `nuxt dev` does not have.
 *
 *   pnpm --filter @event-map/web build && pnpm preview:web
 *
 * Static responses carry the security headers the build wrote to
 * `apps/web/.output/security-headers.json`, as the real host must send them.
 *
 * PORT (default 3040) and EVENT_MAP_SERVER (default http://127.0.0.1:8080) change the
 * addresses. Listens on localhost only: a service worker needs a secure context, which
 * localhost is.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize } from 'node:path';

const output = join(import.meta.dirname, '..', 'apps', 'web', '.output');
const root = join(output, 'public');
const security = JSON.parse(
  await readFile(join(output, 'security-headers.json'), 'utf8').catch(() => {
    throw new Error('No security-headers.json: build the app again.');
  }),
) as Record<string, string>;
// HSTS belongs to the real host, which serves HTTPS; plain-HTTP localhost has no use for it.
delete security['Strict-Transport-Security'];
const port = Number(process.env['PORT'] ?? 3040);
const api = new URL(process.env['EVENT_MAP_SERVER'] ?? 'http://127.0.0.1:8080');

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

async function file(path: string): Promise<string | null> {
  const full = normalize(join(root, path));
  if (!full.startsWith(root)) return null;
  try {
    return (await stat(full)).isFile() ? full : null;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const upstream = request(
      {
        host: api.hostname,
        port: api.port,
        method: req.method,
        path: url.pathname.slice(4) + url.search,
        headers: req.headers,
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('error', () => {
      res.writeHead(502).end();
    });
    req.pipe(upstream);
    return;
  }
  const path =
    (await file(url.pathname === '/' ? 'index.html' : url.pathname)) ??
    (extname(url.pathname) ? null : await file('200.html'));
  if (!path) {
    res.writeHead(404, security).end();
    return;
  }
  res.writeHead(200, {
    ...security,
    'content-type': types[extname(path)] ?? 'application/octet-stream',
    // Hashed build files never change; everything else is checked on every load.
    'cache-control': url.pathname.startsWith('/_nuxt/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  });
  createReadStream(path).pipe(res);
});

// WebSocket upgrades to /api/ws pass through as raw TCP.
server.on('upgrade', (req, socket, head) => {
  const upstream = connect(Number(api.port), api.hostname, () => {
    const path = (req.url ?? '/').replace(/^\/api/, '');
    const headers = Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`);
    upstream.write([`${req.method} ${path} HTTP/1.1`, ...headers, '', ''].join('\r\n'));
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Production build on http://localhost:${port} (API → ${api.origin})`);
});
