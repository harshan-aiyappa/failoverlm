/**
 * A local test stack for the console: the real FailoverLM gateway in front of its own fake
 * provider, on loopback only. Nothing here calls a real provider or needs an API key.
 *
 * Ports sit in the dynamic/private range (49152-65535), which IANA never assigns to a service, so
 * they can't clash with a gateway, Postgres or Grafana already running on their usual ports:
 *
 *   npm run stack                      gateway :51301, fake provider :51302, control :51303
 *   npm run stack -- --with-stores     also budgets and the ledger, in Valkey and Postgres
 *                                      (--valkey-url / --database-url; the defaults match
 *                                      docker-compose.yml's ports, 6390 and 5442)
 *   npm run stack -- --with-stores --auth
 *                                      also tenant keys: every request needs a key made with
 *                                      `npm run keys` against the same database
 *   npm run stack -- --otlp http://127.0.0.1:4318
 *                                      also send traces and metrics to the observability stack
 *
 * The control port lets the console's playground script how the next answer from one fake model
 * breaks (POST /script), so a failover can be watched through the real gateway, end to end.
 * Then point the console at it:
 *
 *   FAILOVERLM_GATEWAY_URL=http://127.0.0.1:51301 FAILOVERLM_LOCAL_STACK_URL=http://127.0.0.1:51303 \
 *   FAILOVERLM_CONFIG_PATH=.local-stack/gateway.json npm run dev
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import type { FailMode } from "../../src/testing/fake-provider.ts";

/** The fake's break modes (src/testing/fake-provider.ts keeps its list private). */
const FAIL_MODES: readonly FailMode[] = ["error-event", "end-early", "reset", "stall"];

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(web, "..");
const { values } = parseArgs({
  options: {
    "with-stores": { type: "boolean", default: false },
    auth: { type: "boolean", default: false },
    otlp: { type: "string" },
    "gateway-port": { type: "string", default: "51301" },
    "fake-port": { type: "string", default: "51302" },
    "control-port": { type: "string", default: "51303" },
    "valkey-url": { type: "string", default: "redis://127.0.0.1:6390" },
    "database-url": { type: "string", default: "postgres://failoverlm@127.0.0.1:5442/failoverlm" },
  },
});
const ports = {
  gateway: Number(values["gateway-port"]),
  fake: Number(values["fake-port"]),
  control: Number(values["control-port"]),
};
for (const [name, port] of Object.entries(ports)) {
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error(`--${name}-port must be a port number from 1024`);
}

/** About 90 words, so a stream is long enough to watch it break and carry on. */
const ANSWER =
  "A gateway earns its keep on the bad day. When the first provider stops in the middle of an answer, " +
  "the caller should not have to know. FailoverLM keeps the words that already reached the caller, " +
  "asks the next model on the route to carry on from exactly there, and cleans the join so nothing is " +
  "repeated or lost. The caller sees one answer, a little slower, and a failover note in the stream that " +
  "says who took over, from whom, how, and after how much text. The budget is held before each attempt " +
  "and settled after it, so a failover never charges twice.";
const MODELS = ["primary", "backup", "last-resort"] as const;
const steady = { text: ANSWER, tokenDelayMs: 35, continues: true };

const fake = await startFakeProvider({ port: ports.fake, defaultScenario: steady });

// ---------- control: script the next answer of one model ----------

const control = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && req.url === "/health") return send(200, { status: "ok", models: MODELS });
  if (req.method !== "POST" || req.url !== "/script") return send(404, { error: "GET /health or POST /script" });
  let raw = "";
  req.on("data", (part: Buffer) => {
    raw += part.toString("utf8");
    if (raw.length > 2_000) req.destroy();
  });
  req.on("end", () => {
    let body: { model?: unknown; failMode?: unknown; failAfterTokens?: unknown };
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return send(400, { error: "body is not JSON" });
    }
    const model = MODELS.find((name) => name === body.model);
    const failAfterTokens = body.failAfterTokens;
    if (model === undefined) return send(400, { error: `model must be one of ${MODELS.join(", ")}` });
    if (typeof failAfterTokens !== "number" || !Number.isInteger(failAfterTokens) || failAfterTokens < 0 || failAfterTokens > 200) {
      return send(400, { error: "failAfterTokens must be a whole number from 0 to 200" });
    }
    const failMode = body.failMode === "none" ? "none" : FAIL_MODES.find((mode) => mode === body.failMode);
    if (failMode === undefined) return send(400, { error: `failMode must be none or one of ${FAIL_MODES.join(", ")}` });
    // One break at a time, as the playground says. The fake queues scripted answers, so without this a
    // disarm would wait behind the break it meant to cancel, and a second arm behind the first.
    fake.reset();
    if (failMode === "none") return send(200, { scripted: model, failMode: "none" });
    fake.script(model, { ...steady, failAfterTokens, failMode });
    console.log(`[stack] next answer from fake/${model}: breaks after ${failAfterTokens} tokens (${failMode})`);
    return send(200, { scripted: model, failMode, failAfterTokens });
  });
});
control.listen(ports.control, "127.0.0.1");

// ---------- the gateway's config ----------

const fakeUrl = `http://127.0.0.1:${ports.fake}`;
const config: Record<string, unknown> = {
  server: { host: "127.0.0.1", port: ports.gateway },
  providers: { fake: { baseUrl: `${fakeUrl}/v1`, firstTokenTimeoutMs: 3_000, tokenGapTimeoutMs: 1_500 } },
  routes: {
    relay: {
      maxOutputTokens: 512,
      targets: MODELS.map((model) => ({ provider: "fake", model, continuation: "prefill" })),
    },
    "relay-instruction": {
      maxOutputTokens: 512,
      targets: [
        { provider: "fake", model: "primary", continuation: "instruction" },
        { provider: "fake", model: "backup", continuation: "instruction" },
      ],
    },
    // Routing by difficulty (ADR 0010): short questions go to relay-instruction, multi-step ones to relay.
    helpdesk: { difficulty: { tiers: { fast: "relay-instruction", strong: "relay" }, scorer: "heuristic", threshold: 0.5 } },
  },
  egress: { allow: [fakeUrl] },
};
if (values["with-stores"]) {
  config.prices = Object.fromEntries(MODELS.map((model) => [`fake/${model}`, { id: "fake-free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 }]));
  config.money = {
    shadowPrice: { id: "shadow-0.15-0.60", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
    budgetBasis: "shadow",
    tenants: { default: { dailyMicros: 100_000 }, demo: { dailyMicros: 20_000, features: { summarise: { dailyMicros: 5_000 } } } },
  };
}
if (values.auth) {
  // Keys live in Postgres, so they need the stores.
  if (!values["with-stores"]) throw new Error("--auth needs --with-stores: keys live in Postgres");
  config.auth = { cacheMs: 5_000 };
}
const dir = join(web, ".local-stack");
mkdirSync(dir, { recursive: true });
const configPath = join(dir, "gateway.json");
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

// ---------- the gateway itself, unchanged ----------

const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "development" };
if (values["with-stores"]) {
  env.FAILOVERLM_VALKEY_URL = values["valkey-url"];
  env.FAILOVERLM_DATABASE_URL = values["database-url"];
}
if (values.otlp !== undefined) {
  env.OTEL_EXPORTER_OTLP_ENDPOINT = values.otlp;
  env.OTEL_SERVICE_NAME = "failoverlm-local-stack";
}
const gateway = spawn(process.execPath, [join(root, "scripts/gateway.ts"), "--config", configPath], { cwd: root, env, stdio: ["ignore", "inherit", "inherit"] });

console.log(`[stack] fake provider ${fake.baseUrl}, control http://127.0.0.1:${ports.control}, gateway http://127.0.0.1:${ports.gateway}`);
console.log(`[stack] config ${configPath}${values["with-stores"] ? " (budgets and ledger on)" : ""}${values.auth ? ", keys on" : ""}${values.otlp ? `, telemetry to ${values.otlp}` : ""}`);

let stopping = false;
async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  gateway.kill("SIGTERM");
  control.close();
  await fake.close();
  process.exit(code);
}
gateway.on("exit", (code) => {
  if (!stopping) {
    console.error(`[stack] the gateway stopped (exit ${code ?? "signal"})`);
    void stop(1);
  }
});
process.once("SIGINT", () => void stop(0));
process.once("SIGTERM", () => void stop(0));
