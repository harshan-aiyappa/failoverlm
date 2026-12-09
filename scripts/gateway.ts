/**
 * Starts the gateway.
 *
 *   npm run gateway                                  config/failoverlm.example.json
 *   npm run gateway -- --config path/to/config.json
 *
 * Provider keys come from the environment; a .env file in the repo root is
 * loaded first if there is one. A bad config stops it before it listens.
 *
 * With budgets on (`money` in the config, e.g. config/failoverlm.budgets.example.json),
 * it needs Valkey and Postgres (docker compose up -d) and won't start without
 * both; the ledger's tables are created on start if they're missing.
 */
import { existsSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { ConfigError, DATABASE_URL_ENV, VALKEY_URL_ENV, loadConfig } from "../src/config.ts";
import { jsonLogger } from "../src/log.ts";
import { createValkeyBudgetStore } from "../src/money/budget-store.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";
import { createMoney } from "../src/money/money.ts";
import type { Money } from "../src/money/money.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const envFile = `${root}.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values } = parseArgs({
  options: { config: { type: "string", default: `${root}config/failoverlm.example.json` } },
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
  money = createMoney({ config: config.money, store, ledger, log });
}

const server = createGatewayServer({ config, log, chat: createChatHandler({ env: process.env, money }) });
server.listen(config.server.port, config.server.host);
await once(server, "listening");
const { port } = server.address() as AddressInfo;
log("listening", { url: `http://${config.server.host}:${port}`, routes: Object.keys(config.routes).join(", "), budgets: money !== undefined });

const stop = (signal: string): void => {
  log("stopping", { signal });
  server.close(() => void closeStores());
  // Streams still open after 5 s are cut; their clients see the stream end without [DONE].
  setTimeout(() => server.closeAllConnections(), 5_000).unref();
};
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));
