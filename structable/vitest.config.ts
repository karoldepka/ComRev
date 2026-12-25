import { defineConfig } from 'vitest/config';

// Unit tests of the app's logic (services, utils): `pnpm test`. The browser checks against a deployed site are in
// e2e/ (`pnpm test:e2e`).
export default defineConfig({
  test: {
    environment: 'node',
    // Threads share one process; the default forks start a process per file and took 3-21 s instead of ~2 s.
    pool: 'threads',
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**', '.next/**', 'e2e/**'],
    // Formula errors are logged as warnings; the tests check them themselves.
    env: { NEXT_PUBLIC_LOG_LEVEL: 'error' },
  },
});
