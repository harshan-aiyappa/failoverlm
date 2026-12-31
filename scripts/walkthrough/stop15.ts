/**
 * Walkthrough, Stop 15 (observability, before the SLO work): how the gateway
 * judges each request (good, bad or excluded), what the "Good requests" stat
 * makes of that, and which instruments have no panel.
 *
 *   node scripts/walkthrough/stop15.ts
 *
 * One process, no Docker: the fake provider and the real gateway, with
 * in-memory OpenTelemetry exporters registered in place of the OTLP ones (as
 * test/telemetry.test.ts does). The SLO itself is in docs/slo.md: nothing here
 * proposes a number.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { DiagLogLevel, SpanKind, SpanStatusCode, diag, metrics, trace } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import type { DataPoint } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { createMoney } from "../../src/money/money.ts";
import { loadPrompts } from "../../src/prompts/registry.ts";
import { createPromptRunner } from "../../src/prompts/runner.ts";
import { createHealth } from "../../src/routing/health.ts";
import { createKeyAuth } from "../../src/security/keys.ts";
import { createRateLimiter } from "../../src/security/rate-limit.ts";
import { resetMeters } from "../../src/telemetry.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

class Reader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}
/** OpenTelemetry's own warnings, as scripts/gateway.ts logs them (telemetry_problem). */
const warnings: string[] = [];
const keep = (message: string) => warnings.push(String(message));
diag.setLogger({ error: keep, warn: keep, info: () => {}, debug: () => {}, verbose: () => {} }, DiagLogLevel.WARN);
const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
const reader = new Reader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
resetMeters();

const fake = await startFakeProvider();
const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl } },
    routes: {
      support: { targets: [{ provider: "fake", model: "m" }] },
      pair: { targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] },
    },
    prices: { "fake/m": free, "fake/primary": free, "fake/backup": free },
    money: {
      shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      tenants: { acme: { dailyMicros: 1_000_000 }, poor: { dailyMicros: 1 } },
    },
    auth: { cacheMs: 0 },
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);
const keyStore = createMemoryKeyStore();
const acme = (await keyStore.create({ tenant: "acme" })).key;
const poor = (await keyStore.create({ tenant: "poor" })).key;
const newco = (await keyStore.create({ tenant: "newco" })).key; // a key whose tenant the config has no budget for
const log = memoryLogger();
const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger: createMemoryLedger(), log }) });
const registry = await loadPrompts(fileURLToPath(new URL("../../prompts/", import.meta.url)));
const gateway = createGatewayServer({
  config,
  log,
  chat,
  prompts: { registry, run: createPromptRunner({ chat }) },
  auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() },
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;

/** One request; returns what the root span says about it. */
async function judge(label: string, init: { key?: string; path?: "chat" | "prompt"; route?: string; abortMs?: number } = {}) {
  exporter.reset();
  const path = init.path === "prompt" ? "/v1/prompts/run" : "/v1/chat/completions";
  const body =
    init.path === "prompt"
      ? { prompt: "ticket-triage@3", route: init.route ?? "support", variables: { ticket_text: "Charged twice for March." } }
      : { model: init.route ?? "support", messages: [{ role: "user", content: "What is your refund policy?" }] };
  const started = performance.now();
  let status: number | string;
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${init.key ?? acme}` },
      body: JSON.stringify(body),
      ...(init.abortMs !== undefined ? { signal: AbortSignal.timeout(init.abortMs) } : {}),
    });
    await res.arrayBuffer();
    status = res.status;
  } catch {
    status = `gave up at ${init.abortMs} ms`;
  }
  const ms = Math.round(performance.now() - started);
  let span;
  for (let i = 0; i < 300 && span === undefined; i++) {
    span = exporter.getFinishedSpans().find((s) => s.kind === SpanKind.SERVER);
    if (span === undefined) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const outcome = String(span?.attributes["failoverlm.outcome"]);
  const sli = String(span?.attributes["failoverlm.sli"]);
  const spanStatus = span === undefined ? "?" : span.status.code === SpanStatusCode.OK ? "OK" : span.status.code === SpanStatusCode.ERROR ? "ERROR" : "unset";
  console.log(`  ${label.padEnd(52)} ${String(status).padEnd(17)} ${outcome.padEnd(22)} ${sli.padEnd(9)} span ${spanStatus.padEnd(6)} ${ms} ms`);
  return span;
}

console.log("== 1. How the gateway judges a request (root span: outcome, SLI, status)");
console.log(`  ${"request".padEnd(52)} ${"caller got".padEnd(17)} ${"outcome".padEnd(22)} ${"SLI".padEnd(9)} span          took`);
fake.script("m", { text: "Within 14 days." });
await judge("chat, answered");
fake.script("m", { text: "Within 14 days, and", finishReason: "length" });
await judge("chat, cut off at max_tokens");
fake.script("m", { text: "Refunds are", finishReason: "content_filter" });
await judge("chat, filtered after some text");
fake.script("m", { text: '{"category": "bil', finishReason: "content_filter" }, { text: '{"category": "bil', finishReason: "content_filter" });
await judge("prompt run, filtered after some text (placeholder checks)", { path: "prompt" });
fake.script("primary", { status: 503 }, { status: 503 });
fake.script("backup", { text: "Within 14 days." });
await judge("chat, first target down, the backup answered", { route: "pair" });
fake.script("m", { text: "Within 14 days.", firstTokenDelayMs: 2_500 });
await judge("chat, answered after 2.5 s", {});
await judge("chat, a key whose tenant has no budget in config", { key: newco });
await judge("chat, the tenant's own budget (1 µ$)", { key: poor });
keyStore.down = true;
await judge("chat, the key store unreachable");
keyStore.down = false;
console.log("");

console.log("== 2. An outage the callers give up on first (first token after 3 s, callers wait 500 ms)");
const warnedBefore = warnings.length;
let summarised = 0;
for (let i = 0; i < 5; i++) {
  fake.script("m", { text: "Within 14 days.", firstTokenDelayMs: 3_000 });
  const span = await judge(`chat ${i + 1} of 5`, { abortMs: 500 });
  if (span?.events.some((event) => event.name === "failoverlm.chat")) summarised += 1;
}
await new Promise((resolve) => setTimeout(resolve, 3_000)); // the chat handler ends each request once its provider call does
const late = warnings.slice(warnedBefore).filter((message) => message.includes("ended Span"));
console.log(`  OpenTelemetry warnings while the handler finished: ${late.length} × "${late[0]?.replace(/\{.*\}/, "{…}") ?? "none"}"`);
console.log(`  root spans that carry the chat handler's summary event: ${summarised} of 5`);
console.log("  (checkpoint 2: the root span ends once the response has closed AND the handler has finished; its duration is still the caller's)\n");

const points = async (name: string) => {
  const all = (await reader.collect()).resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
  return (all.find((metric) => metric.descriptor.name === name)?.dataPoints ?? []) as DataPoint<number>[];
};
console.log("== 3. What the counters hold, and the dashboard's \"Good requests\" stat: good ÷ (good + bad)");
const bySli = new Map<string, number>();
for (const point of await points("failoverlm.requests")) bySli.set(String(point.attributes.sli), (bySli.get(String(point.attributes.sli)) ?? 0) + point.value);
const good = bySli.get("good") ?? 0;
const bad = bySli.get("bad") ?? 0;
console.log(`  failoverlm.requests: good ${good} · bad ${bad} · excluded ${bySli.get("excluded") ?? 0}`);
console.log(`  "Good requests" = ${good} / ${good + bad} = ${((100 * good) / (good + bad)).toFixed(1)}%: the 5 callers who gave up aren't in it`);
console.log(`  if the outage were all there was: 0 / 0 → the stat shows "No data", not 0%`);
const fallbacks = (await points("failoverlm.fallbacks")).reduce((sum, point) => sum + point.value, 0);
console.log(`  failoverlm.fallbacks: ${fallbacks} (the backup answer above)\n`);

gateway.closeAllConnections();
gateway.close();
await fake.close();

console.log("== 4. Instruments without a panel (src/telemetry.ts against observability/dashboards/failoverlm.json)");
const source = await readFile(fileURLToPath(new URL("../../src/telemetry.ts", import.meta.url)), "utf8");
const dashboard = JSON.parse(await readFile(fileURLToPath(new URL("../../observability/dashboards/failoverlm.json", import.meta.url)), "utf8")) as { panels: { title: string; targets?: { expr?: string }[] }[] };
const exprs = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr ?? "")).join("\n");
for (const [, name] of source.matchAll(/create(?:Counter|Histogram)\("([^"]+)"/g)) {
  const prom = (name ?? "").replaceAll(".", "_");
  if (!exprs.includes(prom)) console.log(`  ${name} → no panel`);
}
