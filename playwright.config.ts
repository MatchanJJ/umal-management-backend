import { defineConfig, devices } from '@playwright/test';

// e2e (locally and in CI): wrangler (API + local D1, ENV=local from .dev.vars) on :8788 and next dev on :3100 proxying /api.
// Sign-in uses the ENV-gated POST /api/test/login, so these never run against preview/production.
export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI, // a stray test.only must not silently skip the rest in CI
  workers: 1,
  // CI runners are sometimes much slower (next dev compiles each page on its first visit): give them 2× the test time
  // and 3× the wait for each check. Local runs keep the strict limits.
  timeout: process.env.CI ? 120_000 : 60_000,
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  // One line per test (CI's default "dot" output never ends its line, so a cancelled job's log showed no progress at all).
  reporter: 'list',
  use: { baseURL: 'http://localhost:3100', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: [
    { command: 'pnpm exec wrangler pages dev --port 8788 --binding AI_PROVIDER=fake', url: 'http://localhost:8788/api/health', reuseExistingServer: false, timeout: 120_000 },
    { command: 'pnpm exec next dev --port 3100', url: 'http://localhost:3100', reuseExistingServer: true, timeout: 120_000 },
  ],
});
