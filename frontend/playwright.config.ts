import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PORT ?? "3000");
const baseURL = process.env.NEXT_PUBLIC_APP_URL || `http://localhost:${port}`;
const isCI = !!process.env.CI;

export default defineConfig({
  // Run the legacy specs under e2e/ and the issue specs under tests/e2e/.
  testDir: ".",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: 1,
  reporter: [
    ["html", { outputFolder: "playwright-report", open: "never" }],
    ["list"],
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: /\/e2e\/specs\/_seed\.setup\.spec\.ts$/,
    },
    {
      name: "chromium-desktop",
      dependencies: ["setup"],
      testMatch: /(\/e2e\/specs\/|\/tests\/e2e\/(?!core-user-journeys\.spec\.ts)).*\.spec\.ts$/,
      testIgnore: /\/e2e\/specs\/_seed\.setup\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 832 },
      },
    },
    {
      name: "chromium-mobile",
      dependencies: ["setup"],
      testMatch: /(\/e2e\/specs\/|\/tests\/e2e\/(?!core-user-journeys\.spec\.ts)).*\.spec\.ts$/,
      testIgnore: /\/e2e\/specs\/_seed\.setup\.spec\.ts$/,
      use: {
        ...devices["Pixel 5"],
      },
    },
    {
      name: "legacy-desktop",
      testMatch: /(?<!\/tests)\/e2e\/[^/]+\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 832 },
      },
    },
  ],
  webServer: isCI
    ? {
        command: "npm run build && npm run start",
        port,
        timeout: 240_000,
        reuseExistingServer: !isCI,
        env: {
          NODE_ENV: "test",
          APP_MODE: "test",
          NEXT_PUBLIC_APP_MODE: "test",
          NEXT_PUBLIC_E2E_MODE: "true",
          NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "cryptara-demo",
          NEXT_PUBLIC_APP_URL: baseURL,
          NEXT_PUBLIC_STELLAR_NETWORK: "stellar-testnet",
        },
      }
    : {
        command: "npm run dev",
        port,
        timeout: 120_000,
        reuseExistingServer: !isCI,
        env: {
          NODE_ENV: "test",
          APP_MODE: "test",
          NEXT_PUBLIC_APP_MODE: "test",
          NEXT_PUBLIC_E2E_MODE: "true",
          NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "cryptara-demo",
          NEXT_PUBLIC_APP_URL: baseURL,
          NEXT_PUBLIC_STELLAR_NETWORK: "stellar-testnet",
        },
      },
});
