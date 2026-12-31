/**
 * Starts the gateway.
 *
 *   npm run gateway                                  config/failoverlm.example.json
 *   npm run gateway -- --config path/to/config.json
 *   npm run gateway -- --drafts                      also serve prompts not released yet
 *
 * Provider keys come from the environment; a .env file in the repo root is
 * loaded first if there is one. A bad config stops it before it listens.
 *
 * With budgets on (`money` in the config, e.g. config/failoverlm.budgets.example.json),
 * it needs Valkey and Postgres (docker compose up -d) and won't start without
 * both; the ledger's tables are created on start if they're missing.
 *
 * Prompts are read from prompts/ (--prompts to change it). A released prompt
 * whose file changed, or a pin to a version that isn't there, stops it.
 *
 * With tenant keys on (`auth` in the config, e.g. config/failoverlm.secure.example.json),
 * every request needs a key (npm run keys -- create --tenant <name>); keys
 * live in Postgres, which must be reachable to start. Without `auth`, the
 * tenant header says who pays and the start-up line says keys are off.
 *
 * With OTEL_EXPORTER_OTLP_ENDPOINT set, traces and metrics go there over
 * OTLP/HTTP (S7): `docker compose --profile observability up -d` runs a local
 * collector with Grafana on http://127.0.0.1:3300. Unset, they're off.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MAX_BODY_BYTES, createGatewayServer, whenIdle } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { createMcpEndpoint, McpConfigError, McpLockError } from "../src/mcp/endpoint.ts";
import type { McpEndpoint } from "../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import { ConfigError, DATABASE_URL_ENV, VALKEY_URL_ENV, loadConfig } from "../src/config.ts";
import { jsonLogger } from "../src/log.ts";
import { createValkeyBudgetStore } from "../src/money/budget-store.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";
import { createMoney } from "../src/money/money.ts";
import type { Money } from "../src/money/money.ts";
import { PromptError, loadPrompts, pinProblems } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createKeyAuth, createPostgresKeyStore } from "../src/security/keys.ts";
import type { KeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { startTelemetry } from "../src/telemetry-sdk.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const envFile = `${root}.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values } = parseArgs({
  options: {
    config: { type: "string", default: `${root}config/failoverlm.example.json` },
    prompts: { type: "string", default: `${root}prompts/` },
    drafts: { type: "boolean", default: false },
  },
});
const configPath = values.config;

let config;
try {
  config = await loadConfig(configPath, process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`Config ${configPath} is not usable:\n${error.problems.map((problem) => `  - ${problem}`).join("\n")}`);
    process.exit(1);
  }
  throw error;
}

const log = jsonLogger();
// Before anything records: instruments and tracers bind to the providers registered here.
const { version } = JSON.parse(await readFile(`${root}package.json`, "utf8")) as { version: string };
const telemetry = startTelemetry({ env: process.env, log, version });

let money: Money | undefined;
let closeStores = async (): Promise<void> => {};
if (config.money !== undefined) {
  // parseConfig has checked both variables are set. Their values may hold a password: never printed.
  const store = createValkeyBudgetStore({ url: process.env[VALKEY_URL_ENV] ?? "" });
  const ledger = createPostgresLedger({ url: process.env[DATABASE_URL_ENV] ?? "" });
  closeStores = async () => {
    await store.close();
    await ledger.close();
  };
  for (const [name, check] of [
    [`Valkey (${VALKEY_URL_ENV})`, () => store.ping()],
    [`Postgres (${DATABASE_URL_ENV})`, async () => {
      await ledger.ping();
      await ledger.migrate();
    }],
  ] as const) {
    try {
      await check();
    } catch (error) {
      console.error(`Budgets are on, but ${name} isn't usable: ${error instanceof Error ? error.message : "unknown error"}. Is docker compose up?`);
      await closeStores();
      process.exit(1);
    }
  }
  // A price id means one price for ever: an id the ledger has seen with other numbers stops the start.
  const priceProblems = await ledger.registerPrices([config.money.shadowPrice, ...Object.values(config.prices)]);
  if (priceProblems.length > 0) {
    console.error(`Config ${configPath} changes prices the ledger already has rows for:\n${priceProblems.map((problem) => `  - ${problem}`).join("\n")}`);
    await closeStores();
    process.exit(1);
  }
  money = createMoney({ config: config.money, store, ledger, log });
}

let keys: KeyAuth | undefined;
if (config.auth !== undefined) {
  const keyStore = createPostgresKeyStore({ url: process.env[DATABASE_URL_ENV] ?? "" });
  const closeBudgetStores = closeStores;
  closeStores = async () => {
    await closeBudgetStores();
    await keyStore.close();
  };
  try {
    await keyStore.ping();
    await keyStore.migrate();
  } catch (error) {
    console.error(`Tenant keys are on, but Postgres (${DATABASE_URL_ENV}) isn't usable: ${error instanceof Error ? error.message : "unknown error"}. Is docker compose up?`);
    await closeStores();
    process.exit(1);
  }
  keys = createKeyAuth({ store: keyStore, cacheMs: config.auth.cacheMs, failuresPerMinute: config.auth.failedKeysPerMinute });
  if (config.money !== undefined) {
    // Keys issued for a tenant with no budget get a 403 on every request, which counts against the SLI: say so now.
    const now = Date.now();
    const live = (await keyStore.list()).filter((key) => key.revokedAt === null && (key.expiresAt === null || key.expiresAt.getTime() > now));
    const budgets = config.money.tenants;
    const orphans = [...new Set(live.map((key) => key.tenant))].filter((tenant) => !Object.hasOwn(budgets, tenant)).sort();
    if (orphans.length > 0) log("keys_without_budget", { tenants: orphans.join(", "), keys: live.filter((key) => orphans.includes(key.tenant)).length });
  }
}

let registry;
try {
  registry = await loadPrompts(values.prompts);
} catch (error) {
  if (error instanceof PromptError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
const pins = pinProblems(registry, config.prompts, values.drafts, config.retiredPrompts);
if (pins.length > 0) {
  console.error(`Config ${configPath} pins prompts that can't be served:\n${pins.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}

const chat = createChatHandler({ env: process.env, money });
// One runner for prompt runs over HTTP and over MCP (prompt.<id>).
const runPrompt = createPromptRunner({ chat });
// Tools over MCP (v1.1): refused at start if a tool definition changed without a reviewed tools.lock.json,
// or if mcp.tools names a prompt that can't be served.
let mcp: McpEndpoint | undefined;
if (config.mcp?.enabled === true) {
  try {
    const lock = JSON.parse(await readFile(`${root}${TOOLS_LOCK_FILE}`, "utf8")) as Record<string, string>;
    mcp = await createMcpEndpoint({ config, chat, ...(money !== undefined ? { money } : {}), log, lock, maxBodyBytes: MAX_BODY_BYTES, prompts: { registry, run: runPrompt } });
  } catch (error) {
    const known = error instanceof McpLockError || error instanceof McpConfigError;
    console.error(known ? error.message : `MCP can't start: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exit(1);
  }
}
const server = createGatewayServer({
  config,
  log,
  chat,
  prompts: { registry, run: runPrompt, drafts: values.drafts },
  ...(keys !== undefined ? { auth: { keys, limiter: createRateLimiter() } } : {}),
  ...(mcp !== undefined ? { mcp } : {}),
});
server.listen(config.server.port, config.server.host);
await once(server, "listening");
const { port } = server.address() as AddressInfo;
log("listening", { url: `http://${config.server.host}:${port}`, routes: Object.keys(config.routes).join(", "), budgets: money !== undefined, keys: keys !== undefined, telemetry: telemetry !== undefined, prompts: registry.all().filter((prompt) => prompt.released || values.drafts).length, mcp: mcp !== undefined });

const stop = (signal: string): void => {
  log("stopping", { signal });
  // Connections close first; a request can still be writing its ledger row and recording its SLI count
  // and span after that. Wait for it (10 s at most), then close the stores and flush telemetry.
  server.close(() => {
    void whenIdle(server).then((idle) => {
      if (!idle) log("stopping_with_requests_running", { waitedMs: 10_000 });
      return Promise.allSettled([closeStores(), telemetry?.shutdown()]);
    });
  });
  // Streams still open after 5 s are cut; their clients see the stream end without [DONE].
  setTimeout(() => server.closeAllConnections(), 5_000).unref();
};
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));
