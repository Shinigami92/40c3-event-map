import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/web/service-worker/**/*.test.ts',
      'apps/web/security-headers/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
  },
});
