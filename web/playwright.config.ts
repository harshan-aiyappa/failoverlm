import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the real gateway: the local test stack (the gateway in front of its fake
 * provider) and the console on loopback. Both are reused if already running. One worker, because the
 * playground test scripts the fake provider, which is shared.
 *
 * In CI (CI is set) the console runs from its production build (`npm run build` first), so the tests
 * see the strict production policy, and an HTML report is written for the run's artifacts.
 *
 * E2E_ENGINES=firefox,webkit adds the same desktop tests in those engines (after
 * `npx playwright install firefox webkit`). They are Playwright's builds of Gecko and WebKit on this
 * machine, not Firefox or Safari on real devices.
 */
const CONSOLE = "http://127.0.0.1:51300";
const CI = Boolean(process.env.CI);
const ENGINES = new Set((process.env.E2E_ENGINES ?? "").split(",").map((name) => name.trim()));
const DESKTOP = { width: 1280, height: 900 };

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: CI,
  reporter: CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  timeout: 60_000,
  use: { baseURL: CONSOLE, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", testIgnore: /mobile\.spec/, use: { ...devices["Desktop Chrome"], viewport: DESKTOP } },
    { name: "mobile", testMatch: /mobile\.spec/, use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true } },
    ...(ENGINES.has("firefox") ? [{ name: "firefox", testIgnore: /mobile\.spec/, use: { ...devices["Desktop Firefox"], viewport: DESKTOP } }] : []),
    ...(ENGINES.has("webkit") ? [{ name: "webkit", testIgnore: /mobile\.spec/, use: { ...devices["Desktop Safari"], viewport: DESKTOP } }] : []),
  ],
  webServer: [
    { command: "node scripts/local-stack.ts", url: "http://127.0.0.1:51303/health", reuseExistingServer: true, timeout: 60_000 },
    {
      command: CI ? "npm run start" : "npm run dev",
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
