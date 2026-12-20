import { defineConfig } from 'vitest/config';

// End-to-end tests run against a live stack (docker compose up) and are slow: one file at a time, long timeouts.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    testTimeout: 240_000,
    hookTimeout: 240_000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
