// https://nuxt.com/docs/api/configuration/nuxt-config
import { readFileSync } from 'node:fs';

/** The event this build is for, and when it ends (`events/<id>/event.json`). */
const eventId = process.env['NUXT_PUBLIC_EVENT_ID'] ?? '39c3';
const event = JSON.parse(
  readFileSync(new URL(`../../events/${eventId}/event.json`, import.meta.url), 'utf8'),
) as { endsAt: string; timeZone: string };

/**
 * The development simulator (SPEC.md §8.6) is part of `nuxt dev` and, for testing a static
 * build, of builds made with EVENT_MAP_SIMULATOR=1. Other builds do not contain it at all:
 * `__SIMULATOR__` is false there and the bundler drops the code. Never deploy a simulator
 * build to production.
 */
const simulatorInBuild = process.env['EVENT_MAP_SIMULATOR'] === '1';
/** `EVENT_MAP_SIMULATOR=0 pnpm dev:web` shows the app as production builds do, without it. */
const simulatorInDev = process.env['EVENT_MAP_SIMULATOR'] !== '0';

export default defineNuxtConfig({
  $development: { vite: { define: { __SIMULATOR__: JSON.stringify(simulatorInDev) } } },
  $production: { vite: { define: { __SIMULATOR__: JSON.stringify(simulatorInBuild) } } },
  compatibilityDate: '2026-12-15',
  // Lucide icons (ISC licence), compiled into the bundle at build time: the app never asks the
  // Iconify servers for them. autoInstall stays off, so a missing icon set fails the build.
  modules: [['unplugin-icons/nuxt', { compiler: 'vue3', autoInstall: false }]],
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
  // Colours and font sizes, as CSS variables for every component.
  css: ['~/assets/tokens.css'],
  typescript: { strict: true },
  // No inline import map: every inline script needs a hash in the Content Security Policy
  // (modules/security-headers.ts), and this one is not needed.
  experimental: { entryImportMap: false },
  // Which event's generated venue and schedule to load (`NUXT_PUBLIC_EVENT_ID=40c3`), and
  // where the source code of this build is (AGPL section 13; `NUXT_PUBLIC_SOURCE_URL` for a
  // changed version). Both are fixed at build time: the app is static.
  runtimeConfig: {
    public: {
      eventId,
      eventEndsAt: event.endsAt,
      eventTimeZone: event.timeZone,
      sourceUrl: 'https://github.com/Shinigami92/40c3-event-map',
    },
  },
  app: {
    head: {
      title: 'Event Map',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#14161c' },
        { name: 'description', content: 'Indoor map, schedule and friends for the event.' },
        // iOS: full screen from the Home Screen, title under the icon.
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'Event Map' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/svg+xml', href: '/icons/icon.svg' },
        { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' },
      ],
    },
  },
});
