import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Tests run from a checkout, which would make the app a dev build: test what
    // ships. test/app-paths.test.ts covers the dev build.
    env: { LEAGUE_RECORDER_PROFILE: 'installed' },
  },
});
