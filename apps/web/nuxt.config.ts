// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2026-12-15',
  // Client-only PWA: Three.js, sensors and local key storage all live in the browser.
  ssr: false,
  devtools: { enabled: false },
  // Not 3000: that port is commonly taken by other local tools (Grafana, other dev servers).
  devServer: { port: 3040 },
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
