import { createHash } from 'node:crypto';

/*
 * Builds `sw.js` for a production build: the files to cache at install and a version that
 * changes with any of their contents (so browsers see a new service worker).
 */

/** Paths (relative to the public output directory, `/` separators) to cache at install. */
export function precacheList(files: readonly string[]): string[] {
  const keep = files.filter(
    (file) =>
      // `builds/latest.json` tells Nuxt about newer deployments: never from a cache.
      (file.startsWith('_nuxt/') &&
        !file.endsWith('.map') &&
        file !== '_nuxt/builds/latest.json') ||
      file.startsWith('icons/') ||
      file === 'manifest.webmanifest',
  );
  return ['/', ...keep.map((file) => `/${file}`).sort()];
}

export function serviceWorkerSource(
  template: string,
  precache: readonly string[],
  contents: ReadonlyMap<string, Uint8Array>,
): string {
  const hash = createHash('sha256');
  for (const path of precache) {
    hash.update(path);
    hash.update(contents.get(path) ?? new Uint8Array());
  }
  const version = hash.digest('hex').slice(0, 16);
  return template
    .replace("'__VERSION__'", JSON.stringify(version))
    .replace('__PRECACHE__', JSON.stringify(precache));
}
