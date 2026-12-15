/*
 * Service worker of the event map (SPEC.md §17). Generated into the build by
 * `modules/service-worker.ts`, which fills in VERSION and PRECACHE; never registered in
 * development.
 *
 * - The app shell (HTML, scripts, styles, icons) is cached at install, so the app starts
 *   offline. A new build is a new version; the page offers to reload into it.
 * - Venue and schedule data: network first, the last copy when offline. Such a copy carries
 *   the header `x-event-map-offline` with the time it was stored.
 * - The API (`/api/`) is never cached or touched: sessions, invitations and friends always
 *   go to the network.
 */
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const SHELL = `event-map-shell-${VERSION}`;
const DATA = 'event-map-data-v1';
const STORED_AT = 'x-event-map-stored-at';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) =>
        cache.addAll(PRECACHE.map((path) => new Request(path, { cache: 'reload' }))),
      ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('event-map-shell-') && key !== SHELL)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') self.skipWaiting();
});

async function withHeader(response, name, value) {
  const headers = new Headers(response.headers);
  headers.set(name, value);
  return new Response(await response.blob(), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function networkFirst(request) {
  const cache = await caches.open(DATA);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(
        request,
        await withHeader(response.clone(), STORED_AT, new Date().toISOString()),
      );
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (!cached) throw error;
    return withHeader(cached, 'x-event-map-offline', cached.headers.get(STORED_AT) ?? '');
  }
}

async function shellFirst(request, key) {
  const cached = await caches.match(key, { cacheName: SHELL, ignoreSearch: true });
  return cached ?? fetch(request);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(shellFirst(request, '/'));
  } else if (url.pathname.startsWith('/generated/')) {
    event.respondWith(networkFirst(request));
  } else if (PRECACHE.includes(url.pathname)) {
    event.respondWith(shellFirst(request, url.pathname));
  }
});
