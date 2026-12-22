import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the real gateway: the local test stack (the gateway in front of its fake
 * provider) and the console on loopback. Both are reused if already running. One worker, because the
 * playground test scripts the fake provider, which is shared.
 */
const CONSOLE = "http://127.0.0.1:51300";

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: { baseURL: CONSOLE, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", testIgnore: /mobile\.spec/, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "mobile", testMatch: /mobile\.spec/, use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true } },
  ],
  webServer: [
    { command: "node scripts/local-stack.ts", url: "http://127.0.0.1:51303/health", reuseExistingServer: true, timeout: 60_000 },
    {
      command: "npm run dev",
      url: CONSOLE,
      reuseExistingServer: true,
      timeout: 120_000,
      env: {
        FAILOVERLM_GATEWAY_URL: "http://127.0.0.1:51301",
        FAILOVERLM_LOCAL_STACK_URL: "http://127.0.0.1:51303",
        FAILOVERLM_CONFIG_PATH: ".local-stack/gateway.json",
        FAILOVERLM_CONSOLE_FIXTURES: "1",
      },
    },
  ],
});
