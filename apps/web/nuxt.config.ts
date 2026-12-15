// https://nuxt.com/docs/api/configuration/nuxt-config

/**
 * The development simulator (SPEC.md §8.6) is part of `nuxt dev` and, for testing a static
 * build, of builds made with EVENT_MAP_SIMULATOR=1. Other builds do not contain it at all:
 * `__SIMULATOR__` is false there and the bundler drops the code. Never deploy a simulator
 * build to production.
 */
const simulatorInBuild = process.env['EVENT_MAP_SIMULATOR'] === '1';

export default defineNuxtConfig({
  $development: { vite: { define: { __SIMULATOR__: 'true' } } },
  $production: { vite: { define: { __SIMULATOR__: JSON.stringify(simulatorInBuild) } } },
  compatibilityDate: '2026-12-15',
  // Client-only PWA: Three.js, sensors and local key storage all live in the browser.
  ssr: false,
  devtools: { enabled: false },
  // Not 3000: that port is commonly taken by other local tools (Grafana, other dev servers).
  devServer: { port: 3040 },
  // The local backend, same-origin under /api (the simulator's real-server mode uses it).
  nitro: {
    devProxy: {
      '/api': {
        target: process.env['EVENT_MAP_SERVER'] ?? 'http://127.0.0.1:8080',
        ws: true,
      },
    },
  },
  typescript: { strict: true },
  app: {
    head: {
      title: 'Event Map',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      ],
    },
  },
});
