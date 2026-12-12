import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  workers: 1,
  use: {
    headless: true,
    baseURL: 'http://localhost:5173',
    // Use the browser the factory found on this machine; never download one.
    launchOptions: process.env.PLAYWRIGHT_CHROME_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE }
      : {},
  },
  // Start every server the app needs and wait for its port. Fixed ports, no reuse.
  webServer: [
    {
      command: 'npm --prefix server run start',
      port: 3001,
      reuseExistingServer: false,
      timeout: 120000,
      env: { PORT: '3001' },
    },
    {
      command: 'npm --prefix client run dev',
      port: 5173,
      reuseExistingServer: false,
      timeout: 120000,
      env: { BROWSER: 'none', VITE_API_PROXY_TARGET: 'http://localhost:3001' },
    },
  ],
});
