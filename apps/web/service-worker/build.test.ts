import { describe, expect, it } from 'vitest';
import { precacheList, serviceWorkerSource } from './build.ts';

describe('service worker build', () => {
  it('caches the shell, never data or the API', () => {
    expect(
      precacheList([
        'index.html',
        '200.html',
        '_nuxt/entry.abc.js',
        '_nuxt/entry.abc.js.map',
        '_nuxt/entry.css',
        '_nuxt/builds/latest.json',
        'icons/icon-192.png',
        'manifest.webmanifest',
        'generated/venue-39c3.json',
        'sw.js',
      ]),
    ).toEqual([
      '/',
      '/_nuxt/entry.abc.js',
      '/_nuxt/entry.css',
      '/icons/icon-192.png',
      '/manifest.webmanifest',
    ]);
  });

  it('changes the version when any cached file changes', () => {
    const template = "const VERSION = '__VERSION__';\nconst PRECACHE = __PRECACHE__;";
    const files = ['/', '/_nuxt/a.js'];
    const build = (html: string) =>
      serviceWorkerSource(
        template,
        files,
        new Map([
          ['/', new TextEncoder().encode(html)],
          ['/_nuxt/a.js', new Uint8Array([1])],
        ]),
      );
    const first = build('<html>1</html>');
    expect(first).toMatch(/const VERSION = "[0-9a-f]{16}";/);
    expect(first).toContain('const PRECACHE = ["/","/_nuxt/a.js"];');
    expect(build('<html>1</html>')).toBe(first);
    expect(build('<html>2</html>')).not.toBe(first);
  });
});
