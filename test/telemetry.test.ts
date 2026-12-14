/**
 * Traces and metrics (S7), end to end: a client → the gateway → the fake
 * provider, with in-memory OpenTelemetry exporters registered in place of the
 * OTLP ones scripts/gateway.ts uses.
 *
 * What's checked: one trace per request with the right tree, the SLI outcome
 * (good, bad, or excluded) on the root span and the requests counter, trace
 * ids on ledger rows, and that nothing a user wrote or a model answered, and
 * no tenant name, reaches a span or a metric label.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { DiagLogLevel, INVALID_SPAN_CONTEXT, SpanKind, SpanStatusCode, diag, metrics, trace } from "@opentelemetry/api";
import { MetricReader, MeterProvider } from "@opentelemetry/sdk-metrics";
import type { DataPoint, MetricData } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import type { CheckResult, ModelOutput } from "../src/checks/types.ts";
import { parseConfig } from "../src/config.ts";
import type { GatewayConfig, MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { asAttributes, resetMeters, sli, statusOutcome, traceIdOf } from "../src/telemetry.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryLedger } from "../src/testing/memory-money.ts";

/** Reads metrics on demand, for tests. */
class TestReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

const TRIAGE = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice; wants the duplicate back." };
/** Planted in requests: none of it may appear in a span or a metric. */
const SECRET_QUESTION = "Tell me about foxes. My email is jane.doe@example.com";
const TENANT = "acme";

describe("traces and metrics", () => {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  let reader: TestReader;
  let fake: FakeProvider;
  let gateway: Server;
  let base: string;
  let ledger: MemoryLedger;
  let config: GatewayConfig;
  let chatHandler: ReturnType<typeof createChatHandler>;
  const log = memoryLogger();
  let verdicts: CheckResult[] = [];
  const check = (output: ModelOutput): CheckResult => verdicts.shift() ?? { status: "ok", value: JSON.parse(output.text) as unknown, cheapFix: false };

  before(async () => {
    trace.setGlobalTracerProvider(tracerProvider);
    fake = await startFakeProvider();
    const registry = await loadPrompts(fileURLToPath(new URL("../prompts/", import.meta.url)));
    const pre = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
    config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 } },
        routes: {
          pair: { targets: [pre("primary"), pre("backup")] },
          local: { targets: [{ provider: "fake", model: "m" }] },
        },
        prices: {
          "fake/primary": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 },
          "fake/backup": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 },
          "fake/m": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 },
        },
        money: {
          shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
          tenants: { default: { dailyMicros: 1_000_000 }, [TENANT]: { dailyMicros: 1_000_000 }, poor: { dailyMicros: 1 } },
        },
        prompts: { "ticket-triage": { version: 1 } },
      },
      { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
    );
    ledger = createMemoryLedger();
    const chat = createChatHandler({
      env: {},
      health: createHealth(),
      random: () => 0,
      money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }),
    });
    chatHandler = chat;
    gateway = createGatewayServer({ config, log, chat, prompts: { registry, run: createPromptRunner({ chat, check }) } });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    // A fresh MeterProvider per test, so counts start at zero.
    reader = new TestReader();
    metrics.disable();
    metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
    resetMeters();
    exporter.reset();
    ledger.rows.length = 0;
    verdicts = [];
  });
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
    trace.disable();
    metrics.disable();
  });

  const chatRequest = (route: string, init: { stream?: boolean; tenant?: string; signal?: AbortSignal } = {}) =>
    fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-failoverlm-tenant": init.tenant ?? TENANT },
      body: JSON.stringify({ model: route, messages: [{ role: "user", content: SECRET_QUESTION }], stream: init.stream ?? true }),
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
    });

  /** Spans end when the response closes, a moment after the client has the body. */
  const until = async <T>(read: () => T | undefined, what: string): Promise<T> => {
    for (let waited = 0; waited < 3_000; waited += 10) {
      const value = read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const root = (path: string) => until(() => exporter.getFinishedSpans().find((span) => span.name === `POST ${path}`), `the ${path} span`);
  const childrenOf = (parent: ReadableSpan) =>
    exporter
      .getFinishedSpans()
      .filter((span) => span.parentSpanContext?.spanId === parent.spanContext().spanId)
      .sort((a, b) => a.startTime[0] - b.startTime[0] || a.startTime[1] - b.startTime[1]);
  const collected = async (): Promise<MetricData[]> => (await reader.collect()).resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics);
  const points = async (name: string): Promise<DataPoint<unknown>[]> =>
    ((await collected()).find((metric) => metric.descriptor.name === name)?.dataPoints ?? []) as DataPoint<unknown>[];
  const sum = (found: DataPoint<unknown>[], match: Record<string, string> = {}) =>
    found.filter((point) => Object.entries(match).every(([name, value]) => point.attributes[name] === value)).reduce((total, point) => total + (point.value as number), 0);

  it("a mid-stream failover is one trace: the request, the broken attempt, and the continuation", async () => {
    fake.script("primary", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 10 });
    fake.script("backup", { text: DEFAULT_TEXT, continues: true });
    const res = await chatRequest("pair");
    assert.equal(res.status, 200);
    await res.text();

    const request = await root("/v1/chat/completions");
    assert.equal(request.kind, SpanKind.SERVER);
    assert.equal(request.status.code, SpanStatusCode.OK);
    assert.equal(request.attributes["failoverlm.outcome"], "ok");
    assert.equal(request.attributes["failoverlm.sli"], "good");
    assert.equal(request.attributes["failoverlm.route"], "pair");
    assert.equal(request.attributes["http.response.status_code"], 200);

    const [broken, continued] = childrenOf(request);
    assert.equal(childrenOf(request).length, 2);
    assert.equal(broken?.name, "chat primary");
    assert.equal(broken?.kind, SpanKind.CLIENT);
    assert.equal(broken?.status.code, SpanStatusCode.ERROR);
    assert.equal(broken?.attributes["failoverlm.outcome"], "upstream_error_event");
    assert.equal(broken?.attributes["gen_ai.provider.name"], "fake");
    assert.equal(broken?.attributes["failoverlm.after_failover"], false);
    assert.equal(continued?.name, "chat backup");
    assert.equal(continued?.status.code, SpanStatusCode.OK);
    assert.equal(continued?.attributes["failoverlm.after_failover"], true);
    assert.equal(continued?.attributes["failoverlm.continuation"], "prefill");
    assert.equal(continued?.attributes["failoverlm.failover_reason"], "upstream_error_event");
    assert.deepEqual(continued?.attributes["gen_ai.response.finish_reasons"], ["stop"]);
    for (const span of [broken, continued]) assert.equal(span?.spanContext().traceId, request.spanContext().traceId);

    // The request's summary rides on its span as an event.
    const summary = request.events.find((event) => event.name === "failoverlm.chat");
    assert.equal(summary?.attributes?.["failoverlm.failovers"], 1);
    assert.equal(summary?.attributes?.["failoverlm.attempts"], 2);

    // Both ledger rows lead back to this trace.
    const rows = await until(() => (ledger.rows.length === 2 ? ledger.rows : undefined), "two ledger rows");
    assert.deepEqual(
      rows.map((row) => row.traceId),
      [request.spanContext().traceId, request.spanContext().traceId],
    );

    assert.equal(sum(await points("failoverlm.failovers"), { route: "pair", reason: "upstream_error_event", method: "prefill" }), 1);
    assert.equal(sum(await points("failoverlm.requests"), { route: "pair", sli: "good", outcome: "ok", kind: "chat" }), 1);
    // Each call once, by how it ended: the break mid-stream is the primary's failure.
    assert.equal(sum(await points("failoverlm.attempts"), { model: "primary", result: "upstream_error_event" }), 1);
    assert.equal(sum(await points("failoverlm.attempts"), { model: "backup", result: "ok" }), 1);
    assert.equal(sum(await points("failoverlm.attempts")), 2);
    const ttft = await points("failoverlm.time_to_first_token");
    assert.equal(ttft.reduce((total, point) => total + (point.value as { count: number }).count, 0), 2);
    // A gap for every piece of text after each attempt's first: the token-gap limit is tuned from these.
    const gaps = await points("failoverlm.token_gap");
    assert.ok(gaps.reduce((total, point) => total + (point.value as { count: number }).count, 0) >= 5);
    assert.ok(sum(await points("failoverlm.cost"), { basis: "shadow" }) > 0, "shadow cost is counted");
  });

  it("a prompt run nests its calls and checks under its own span, and a repair still counts as good", async () => {
    fake.script("m", { text: "not json" }, { text: JSON.stringify(TRIAGE) });
    verdicts = [{ status: "repair", errors: ["reply is not JSON"] }];
    const res = await fetch(`${base}/v1/prompts/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "ticket-triage", route: "local", variables: { ticket_text: SECRET_QUESTION } }),
    });
    assert.equal(res.status, 200);
    await res.json();

    const request = await root("/v1/prompts/run");
    assert.equal(request.attributes["failoverlm.outcome"], "repaired");
    assert.equal(request.attributes["failoverlm.sli"], "good");
    assert.equal(request.status.code, SpanStatusCode.OK);
    const [run] = childrenOf(request);
    assert.equal(run?.name, "failoverlm.prompt_run");
    assert.equal(run?.attributes["failoverlm.prompt.id"], "ticket-triage");
    assert.equal(run?.attributes["failoverlm.repairs"], 1);
    assert.deepEqual(
      childrenOf(run as ReadableSpan).map((span) => [span.name, span.attributes["failoverlm.checks.result"] ?? span.attributes["failoverlm.outcome"]]),
      [
        ["chat m", "ok"],
        ["failoverlm.checks", "repair"],
        ["chat m", "ok"],
        ["failoverlm.checks", "ok"],
      ],
    );
    assert.equal(sum(await points("failoverlm.prompt.runs"), { prompt: "ticket-triage@1", outcome: "repaired" }), 1);
  });

  it("a refusal the caller caused is excluded from the SLI, and its span is not an error", async () => {
    const res = await chatRequest("pair", { tenant: "poor", stream: false });
    assert.equal(res.status, 402);
    await res.text();
    const request = await root("/v1/chat/completions");
    assert.equal(request.attributes["failoverlm.outcome"], "budget_exhausted");
    assert.equal(request.attributes["failoverlm.sli"], "excluded");
    assert.equal(request.status.code, SpanStatusCode.UNSET);
    assert.equal(childrenOf(request).length, 0, "nothing was sent upstream");
    assert.deepEqual(
      request.events.filter((event) => event.name === "failoverlm.skipped").map((event) => event.attributes?.["failoverlm.reason"]),
      ["budget", "budget"],
    );
    assert.equal(sum(await points("failoverlm.budget.denials"), { scope: "tenant" }), 2);
    assert.equal(sum(await points("failoverlm.requests"), { sli: "excluded", outcome: "budget_exhausted" }), 1);
  });

  it("every target failing is bad: the request and each attempt are errors, with the upstream status", async () => {
    fake.script("primary", { status: 503 }, { status: 503 });
    fake.script("backup", { status: 503 }, { status: 503 });
    const res = await chatRequest("pair", { stream: false });
    assert.equal(res.status, 502);
    await res.text();
    const request = await root("/v1/chat/completions");
    assert.equal(request.attributes["failoverlm.sli"], "bad");
    assert.equal(request.status.code, SpanStatusCode.ERROR);
    const attempts = childrenOf(request);
    assert.ok(attempts.length >= 2);
    for (const attempt of attempts) {
      assert.equal(attempt.status.code, SpanStatusCode.ERROR);
      assert.equal(attempt.attributes["http.response.status_code"], 503);
      assert.equal(attempt.attributes["error.type"], attempt.attributes["failoverlm.outcome"]);
    }
    assert.equal(sum(await points("failoverlm.requests"), { sli: "bad" }), 1);
  });

  it("a client that leaves mid-answer is client_closed and excluded", async () => {
    fake.script("primary", { tokenDelayMs: 100 });
    const leaving = new AbortController();
    const res = await chatRequest("pair", { signal: leaving.signal });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    leaving.abort();
    const request = await root("/v1/chat/completions");
    assert.equal(request.attributes["failoverlm.outcome"], "client_closed");
    assert.equal(request.attributes["failoverlm.sli"], "excluded");
  });

  it("a client that leaves before any of its answer arrives is abandoned and counted bad (Stop 15: an outage callers give up on)", async () => {
    fake.script("primary", { firstTokenDelayMs: 3_000 });
    fake.script("backup", { firstTokenDelayMs: 3_000 });
    const leaving = new AbortController();
    const sent = chatRequest("pair", { signal: leaving.signal }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300)); // the caller's patience, as in Stop 15
    leaving.abort();
    await sent;
    const request = await root("/v1/chat/completions");
    assert.equal(request.attributes["failoverlm.outcome"], "abandoned");
    assert.equal(request.attributes["failoverlm.sli"], "bad");
    assert.equal(request.status.code, SpanStatusCode.ERROR);
    assert.equal(sum(await points("failoverlm.requests"), { route: "pair", sli: "bad", outcome: "abandoned" }), 1);
  });

  it("ends the root span after the handler, so a client that leaves early causes no writes to an ended span (checkpoint 2)", async () => {
    const warnings: string[] = [];
    const keep = (message: string) => void warnings.push(message);
    diag.setLogger({ error: keep, warn: keep, info: () => {}, debug: () => {}, verbose: () => {} }, DiagLogLevel.WARN);
    try {
      fake.script("primary", { tokenDelayMs: 100 });
      const leaving = new AbortController();
      const res = await chatRequest("pair", { signal: leaving.signal });
      await (res.body as ReadableStream<Uint8Array>).getReader().read();
      leaving.abort();
      const request = await root("/v1/chat/completions");
      const attempts = childrenOf(request);
      assert.ok(attempts.length >= 1, "the cut attempt has its span");
      // The exporter gets spans in the order they end. (Not endTime: each span keeps its own clock
      // anchor, so end times under a millisecond apart can compare the wrong way round.)
      const ended = exporter.getFinishedSpans();
      for (const attempt of attempts) assert.ok(ended.indexOf(attempt) < ended.indexOf(request), "every attempt ended before the request did");
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(warnings.filter((warning) => /ended Span/.test(warning)), []);
    } finally {
      diag.disable();
    }
  });

  it("a key for a tenant with no budget is bad, the operator's mistake; a header naming one is the caller's (checkpoint 2)", async () => {
    const keyStore = createMemoryKeyStore();
    const { key } = await keyStore.create({ tenant: "initech" });
    const keyed = createGatewayServer({ config, log, chat: chatHandler, auth: { keys: createKeyAuth({ store: keyStore }), limiter: createRateLimiter() } });
    keyed.listen(0, "127.0.0.1");
    await once(keyed, "listening");
    try {
      const res = await fetch(`http://127.0.0.1:${(keyed.address() as AddressInfo).port}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: "pair", messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(res.status, 403);
      await res.text();
      const request = await root("/v1/chat/completions");
      assert.equal(request.attributes["failoverlm.outcome"], "tenant_not_configured");
      assert.equal(request.attributes["failoverlm.sli"], "bad");
      assert.equal(sum(await points("failoverlm.requests"), { sli: "bad", outcome: "tenant_not_configured" }), 1);
    } finally {
      keyed.closeAllConnections();
      keyed.close();
    }
    exporter.reset();
    const unkeyed = await chatRequest("pair", { tenant: "nobody", stream: false });
    assert.equal(unkeyed.status, 403);
    await unkeyed.text();
    assert.equal((await root("/v1/chat/completions")).attributes["failoverlm.sli"], "excluded");
    assert.equal(fake.requests.length, 0);
  });

  it("the server's own refusals get a span by status; health checks get none", async () => {
    const res = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    assert.equal(res.status, 400);
    await res.text();
    const request = await root("/v1/chat/completions");
    assert.equal(request.attributes["failoverlm.outcome"], "invalid_request");
    assert.equal(request.attributes["failoverlm.sli"], "excluded");

    exporter.reset();
    await (await fetch(`${base}/health`)).text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(exporter.getFinishedSpans(), []);
  });

  it("an unreadable request target (GET //) gets a 400 and, like an unknown path, no span and no SLI count", async () => {
    // Sent raw: a client that tidies its URL would never send this target (see server-request-target.test.ts).
    const status = await new Promise<number>((resolve, reject) => {
      const socket = connect(Number(new URL(base).port), "127.0.0.1", () => socket.write("GET // HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n"));
      let text = "";
      socket.setEncoding("utf8");
      socket.setTimeout(2_000, () => socket.destroy()); // no answer is a failure (status 0), not a hang
      socket.on("data", (chunk: string) => (text += chunk));
      socket.on("error", reject);
      socket.on("close", () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0)));
    });
    assert.equal(status, 400);
    const unknown = await fetch(`${base}/nope`);
    assert.equal(unknown.status, 404);
    await unknown.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(exporter.getFinishedSpans(), [], "neither request is traced");
    assert.equal(sum(await points("failoverlm.requests")), 0, "neither request counts in the SLI");
    assert.ok(log.entries.some((entry) => entry.event === "request" && entry.fields.status === 400 && entry.fields.path === undefined), "the refusal is logged");
  });

  it("no span or metric carries what a user wrote, what a model answered, or a tenant name", async () => {
    fake.script("primary", { failAfterTokens: 3, failMode: "stall", tokenDelayMs: 10 });
    fake.script("backup", { text: DEFAULT_TEXT, continues: true });
    await (await chatRequest("pair")).text();
    fake.script("m", { text: JSON.stringify(TRIAGE) });
    await (
      await fetch(`${base}/v1/prompts/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-failoverlm-tenant": TENANT },
        body: JSON.stringify({ prompt: "ticket-triage", route: "local", variables: { ticket_text: SECRET_QUESTION } }),
      })
    ).text();
    await root("/v1/prompts/run");
    await until(() => (exporter.getFinishedSpans().filter((span) => span.name.startsWith("POST")).length === 2 ? true : undefined), "both requests");

    const spanText = JSON.stringify(exporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes, events: span.events })));
    for (const planted of ["foxes", "jane.doe", "quick brown", "lazy dog", "Charged twice"]) {
      assert.ok(!spanText.includes(planted), `"${planted}" is in a span`);
    }
    const metricText = JSON.stringify((await collected()).map((metric) => metric.dataPoints.map((point) => point.attributes)));
    assert.ok(!metricText.includes(TENANT), "a tenant name is a metric label");
    assert.ok(!metricText.includes("tenant"), "a metric is labelled by tenant");
    // Tenant is a span attribute: one request, one tenant.
    assert.equal((await root("/v1/chat/completions")).attributes["failoverlm.tenant"], TENANT);
  });
});

describe("telemetry helpers", () => {
  it("classifies outcomes for the SLI", () => {
    assert.deepEqual(["ok", "repaired"].map(sli), ["good", "good"]);
    assert.deepEqual(["budget_exhausted", "client_closed", "invalid_request", "unauthorized", "rate_limited", "invalid_variables"].map(sli), Array(6).fill("excluded"));
    // Upstream rate limits are the gateway failing to serve, not the caller's doing.
    assert.deepEqual(["upstream_rate_limited", "deadline_exceeded", "output_check_failed", "no_target_available", "server_error"].map(sli), Array(5).fill("bad"));
    // Checkpoint 2: a key issued for a tenant the config doesn't know is the operator's mistake.
    assert.equal(sli("tenant_not_configured"), "bad");
  });

  it("names the server's own refusals by status", () => {
    assert.deepEqual(
      [400, 401, 403, 404, 405, 413, 429, 500, 503].map((status) => statusOutcome(status, true)),
      ["invalid_request", "unauthorized", "forbidden", "not_found", "invalid_request", "invalid_request", "rate_limited", "server_error", "unavailable"],
    );
    assert.equal(statusOutcome(200, false), "client_closed");
  });

  it("turns log fields into attributes, dropping the empty ones", () => {
    assert.deepEqual(asAttributes({ ttftMs: 12, usageEstimated: false, skipped: undefined, none: null }), { "failoverlm.ttft_ms": 12, "failoverlm.usage_estimated": false });
  });

  it("gives no trace id for a span that isn't recorded", () => {
    assert.equal(traceIdOf(undefined), undefined);
    assert.equal(traceIdOf(trace.wrapSpanContext(INVALID_SPAN_CONTEXT)), undefined);
    assert.equal(traceIdOf(trace.wrapSpanContext({ traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 0 })), undefined, "not sampled");
    assert.equal(traceIdOf(trace.wrapSpanContext({ traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 })), "a".repeat(32));
  });
});
