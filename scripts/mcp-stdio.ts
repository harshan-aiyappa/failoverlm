/**
 * FailoverLM's tools for MCP clients that launch local servers over stdio
 * (v1.1, ADR 0011 decision 15). It forwards every message to a running
 * gateway's POST /mcp; the gateway decides everything (src/mcp/stdio-bridge.ts).
 *
 *   FAILOVERLM_KEY=flm_live_... node scripts/mcp-stdio.ts
 *
 * A client's config launches it with node, as above (or `npm run --silent
 * mcp:stdio`): plain `npm run` prints a banner on stdout, which isn't MCP.
 *
 * Environment (and nothing else: the gateway's .env, with the provider keys,
 * is not read):
 *   FAILOVERLM_GATEWAY_URL  default http://127.0.0.1:8080. Plain http only to
 *                           this machine; anywhere else, https, because the
 *                           key goes with every message.
 *   FAILOVERLM_KEY          the tenant key (npm run keys -- create ...). Leave
 *                           it out only for a gateway running with keys off.
 *   FAILOVERLM_FEATURE      optional: the feature these calls are billed to.
 *
 * stdout carries only MCP messages; everything else goes to stderr.
 */
import { PAYER_NAME } from "../src/api/server.ts";
import { startStdioBridge } from "../src/mcp/stdio-bridge.ts";

const log = (line: string) => process.stderr.write(`${line}\n`);
const stop = (message: string): never => {
  log(`failoverlm mcp bridge: ${message}`);
  process.exit(2);
};

const gatewayUrl = process.env.FAILOVERLM_GATEWAY_URL ?? "http://127.0.0.1:8080";
const url = ((): URL => {
  try {
    return new URL(gatewayUrl);
  } catch {
    return stop("FAILOVERLM_GATEWAY_URL must be a URL, e.g. http://127.0.0.1:8080");
  }
})();
if (url.protocol !== "http:" && url.protocol !== "https:") stop("FAILOVERLM_GATEWAY_URL must be http or https");
if (url.username !== "" || url.password !== "") stop("FAILOVERLM_GATEWAY_URL must not carry credentials; the key goes in FAILOVERLM_KEY");
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
if (url.protocol === "http:" && !loopback) stop("plain http only to this machine: use https for a gateway elsewhere, because the key goes with every message");

const key = process.env.FAILOVERLM_KEY;
if (key !== undefined && !/^[\x21-\x7e]{1,500}$/.test(key)) stop("FAILOVERLM_KEY must be one line of visible characters");
const feature = process.env.FAILOVERLM_FEATURE;
if (feature !== undefined && !PAYER_NAME.test(feature)) stop("FAILOVERLM_FEATURE must be one name: lower-case letters, digits, _ and -");

const bridge = startStdioBridge({
  gatewayUrl: url.origin,
  ...(key !== undefined ? { key } : {}),
  ...(feature !== undefined ? { feature } : {}),
  input: process.stdin,
  output: process.stdout,
  log,
});
log(`failoverlm mcp bridge: forwarding to ${url.origin}/mcp ${key !== undefined ? "with a tenant key" : "without a key (keys must be off)"}`);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => bridge.stop());
await bridge.done;
