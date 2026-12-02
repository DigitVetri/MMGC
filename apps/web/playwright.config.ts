import { defineConfig, devices } from '@playwright/test';
import { E2E_PORT, E2E_SERVER_ENV } from './e2e/env';

const VIEWPORTS = {
  'phone-s': { width: 360, height: 740 },
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  'laptop-s': { width: 1024, height: 768 },
  laptop: { width: 1440, height: 900 },
  desktop: { width: 1920, height: 1080 },
} as const;

const MATRIX_SPECS = /(responsive|a11y)\.spec\.ts/;

export default defineConfig({
  testDir: './e2e',
  // Stage 4 gate: the custody record is consistent after every run (integration E).
  globalTeardown: './e2e/custody-teardown.ts',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${E2E_PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/, use: { ...devices['Desktop Chrome'] } },
    // Functional journeys: once, on a laptop, against the fresh database.
    {
      name: 'functional',
      testIgnore: [MATRIX_SPECS, /auth\.setup\.ts/],
      use: { ...devices['Desktop Chrome'], viewport: VIEWPORTS.laptop },
    },
    // Layout + accessibility on every screen size, signed in via the setup project's storage state.
    ...Object.entries(VIEWPORTS).map(([name, viewport]) => ({
      name,
      testMatch: MATRIX_SPECS,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], viewport, hasTouch: viewport.width < 1024, storageState: 'e2e/.auth/viewMd.json' },
    })),
  ],
  webServer: {
    command: `pnpm build && pnpm exec next start --port ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: E2E_SERVER_ENV,
  },
});
