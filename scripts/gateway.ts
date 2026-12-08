/**
 * Starts the gateway.
 *
 *   npm run gateway                                  config/failoverlm.example.json
 *   npm run gateway -- --config path/to/config.json
 *
 * Provider keys come from the environment; a .env file in the repo root is
 * loaded first if there is one. A bad config stops it before it listens.
 */
import { existsSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import { jsonLogger } from "../src/log.ts";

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
const server = createGatewayServer({ config, log, chat: createChatHandler({ env: process.env }) });
server.listen(config.server.port, config.server.host);
await once(server, "listening");
const { port } = server.address() as AddressInfo;
log("listening", { url: `http://${config.server.host}:${port}`, routes: Object.keys(config.routes).join(", ") });

const stop = (signal: string): void => {
  log("stopping", { signal });
  server.close();
  // Streams still open after 5 s are cut; their clients see the stream end without [DONE].
  setTimeout(() => server.closeAllConnections(), 5_000).unref();
};
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));
