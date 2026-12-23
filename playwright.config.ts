import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.test.ts',
  timeout: 60_000,
  fullyParallel: true,
  workers: process.env['CI'] ? 2 : 4,
  forbidOnly: Boolean(process.env['CI']),
  // On GitHub, failures are also shown as notes on the run.
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
});
