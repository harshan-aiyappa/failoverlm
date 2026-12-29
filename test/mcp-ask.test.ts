/**
 * Tools over MCP, slice M2 (v1.1, ADR 0011): the `ask` tool. It is the HTTP
 * API's non-streamed chat called in process, so the main check is parity: the
 * same request through POST /v1/chat/completions and through `ask` makes the
 * same attempts, the same holds and the same ledger rows (but for `via`),
 * through failover and an exhausted budget alike. Then what is MCP's own: the
 * route and argument checks as tool errors, cancellation by closing the
 * connection, the span tree and the link to the caller's trace.
 *
 * Each test builds its own gateway (fresh breakers, budget counters, ledger
 * and keys) around one shared fake provider, so a parity pair compares two
 * identical gateways, one request each.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import { SpanKind, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { MAX_BODY_BYTES, createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { GatewayConfig, MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMcpEndpoint, MCP_PROTOCOL_VERSION } from "../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import type { AttemptRow } from "../src/money/ledger.ts";
import { createMoney } from "../src/money/money.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryBudgetStore, MemoryLedger } from "../src/testing/memory-money.ts";

const ENV = { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
const META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
};
const NOW = Date.parse("2026-12-29T10:00:00Z");
const QUESTION = [{ role: "user", content: "Where is my refund for order 1234?" }];

type MemoryLogger = ReturnType<typeof memoryLogger>;

interface Stack {
  base: string;
  ledger: MemoryLedger;
  store: MemoryBudgetStore;
  log: MemoryLogger;
  keys: { acme: string; support: string; poor: string; askless: string };
}

interface Reply {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

describe("the ask tool over MCP (M2)", () => {
  let fake: FakeProvider;
  let config: GatewayConfig;
  let lock: Record<string, string>;
  const exporter = new InMemorySpanExporter();
  const servers: Server[] = [];

  before(async () => {
    fake = await startFakeProvider();
    lock = JSON.parse(await readFile(new URL(`../${TOOLS_LOCK_FILE}`, import.meta.url), "utf8")) as Record<string, string>;
    trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
    const target = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
    const price = (id: string) => ({ id, inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 });
    config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl } },
        routes: {
          support: { maxOutputTokens: 300, targets: [target("primary"), target("backup")] },
          other: { targets: [target("primary")] },
          help: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" } } },
          "help-fast": { maxOutputTokens: 150, targets: [target("primary")] },
          "help-strong": { maxOutputTokens: 600, targets: [target("backup")] },
        },
        prices: { "fake/primary": price("p"), "fake/backup": price("b") },
        money: {
          budgetBasis: "cost",
          shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
          tenants: { acme: { dailyMicros: 1_000_000, features: { search: { dailyMicros: 50 } } }, poor: { dailyMicros: 1 } },
        },
        auth: { cacheMs: 0 },
        mcp: {},
      },
      ENV,
    );
  });
  afterEach(() => {
    fake.reset();
    exporter.reset();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });
  after(async () => {
    await fake.close();
    trace.disable();
  });

  /** A fresh gateway: its own breakers, budget counters, ledger and keys. */
  const stack = async (): Promise<Stack> => {
    const log = memoryLogger();
    const store = createMemoryBudgetStore();
    const ledger = createMemoryLedger();
    const money = createMoney({ config: config.money as MoneyConfig, store, ledger, log, now: () => NOW });
    const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money });
    const keyStore = createMemoryKeyStore();
    const mcp = await createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes: MAX_BODY_BYTES });
    const gateway = createGatewayServer({ config, log, chat, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() }, mcp });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    servers.push(gateway);
    const keys = {
      acme: (await keyStore.create({ tenant: "acme" })).key,
      support: (await keyStore.create({ tenant: "acme", routes: ["support"] })).key,
      poor: (await keyStore.create({ tenant: "poor" })).key,
      askless: (await keyStore.create({ tenant: "acme", tools: ["list_routes", "budget_status"] })).key,
    };
    return { base: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, ledger, store, log, keys };
  };

  const ask = async (
    on: Stack,
    args: Record<string, unknown>,
    options: { key?: string; meta?: Record<string, unknown>; headers?: Record<string, string>; signal?: AbortSignal } = {},
  ): Promise<Reply> => {
    const res = await fetch(`${on.base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        "mcp-method": "tools/call",
        "mcp-name": "ask",
        authorization: `Bearer ${options.key ?? on.keys.acme}`,
        ...options.headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ask", arguments: args, _meta: { ...META, ...options.meta } } }),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
  };
  const httpChat = async (on: Stack, body: Record<string, unknown>, key = on.keys.acme): Promise<Reply> => {
    const res = await fetch(`${on.base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ stream: false, ...body }),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
  };
  const result = (reply: Reply) => reply.body.result as { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };
  const toolError = (reply: Reply) => (JSON.parse(result(reply).content[0]?.text ?? "null") as { error: Record<string, unknown> }).error;
  /** A row without what differs between two requests by design: ids (each gateway mints its own key), times, the trace, how it came in. */
  const comparable = (row: AttemptRow) => ({
    ...row,
    ...{ attemptId: undefined, requestId: undefined, keyId: undefined, startedAt: undefined, endedAt: undefined, traceId: undefined, via: undefined },
    hasKey: row.keyId !== undefined,
  });
  /** The request log line and spans are written as the response closes, a moment after the client has it. */
  const until = async <T>(read: () => T | undefined, what: string): Promise<T> => {
    for (let waited = 0; waited < 3_000; waited += 10) {
      const value = read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const rootSpan = () => until(() => exporter.getFinishedSpans().find((span) => span.name === "POST /mcp"), "the /mcp span");

  describe("parity with the HTTP API", () => {
    /** Runs the same request both ways, on two identical gateways, with the provider scripted the same each time. */
    const both = async (script: () => void, args: Record<string, unknown>, key: keyof Stack["keys"] = "acme") => {
      const viaHttp = await stack();
      script();
      const http = await httpChat(viaHttp, { model: args.route, messages: args.messages, ...(args.max_tokens !== undefined ? { max_tokens: args.max_tokens } : {}) }, viaHttp.keys[key]);
      const viaMcp = await stack();
      script();
      const mcp = await ask(viaMcp, args, { key: viaMcp.keys[key] });
      return { http, mcp, httpRows: viaHttp.ledger.rows, mcpRows: viaMcp.ledger.rows };
    };

    it("answers as the HTTP API does, with the same row, marked via mcp:ask", async () => {
      const { http, mcp, httpRows, mcpRows } = await both(() => undefined, { route: "support", messages: QUESTION });
      assert.equal(http.status, 200);
      const value = result(mcp).structuredContent ?? {};
      const choice = (http.body.choices as { message: { content: string } }[])[0];
      assert.equal(value.text, choice?.message.content);
      assert.equal(value.text, DEFAULT_TEXT);
      assert.deepEqual(
        { model: value.model, route: value.route, attempts: value.attempts, failovers: value.failovers, finishReason: value.finishReason },
        { model: "primary", route: "support", attempts: 1, failovers: 0, finishReason: "stop" },
      );
      assert.equal(mcpRows.length, 1);
      assert.deepEqual(mcpRows.map(comparable), httpRows.map(comparable));
      assert.equal(mcpRows[0]?.via, "mcp:ask");
      assert.equal(httpRows[0]?.via, undefined, "an HTTP row is written as via http");
      // What the result says it cost is what the ledger charged, on the budget basis.
      assert.deepEqual(value.cost, { micros: mcpRows[0]?.costMicros, basis: "cost" });
      assert.ok((mcpRows[0]?.costMicros ?? 0) > 0);
      assert.deepEqual(value.usage, { inputTokens: mcpRows[0]?.inputTokens, outputTokens: mcpRows[0]?.outputTokens, estimated: false });
    });

    it("fails over before the first token the same way: the same attempts and rows", async () => {
      const script = () => fake.script("primary", { status: 503 }, { status: 503 });
      const { http, mcp, httpRows, mcpRows } = await both(script, { route: "support", messages: QUESTION });
      assert.equal(http.status, 200);
      const value = result(mcp).structuredContent ?? {};
      assert.deepEqual([value.model, value.attempts, value.failovers], ["backup", 3, 0]);
      assert.deepEqual(mcpRows.map(comparable), httpRows.map(comparable));
    });

    it("continues a broken answer the same way: one failover, the same two rows", async () => {
      const script = () => {
        fake.script("primary", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 5 });
        fake.script("backup", { continues: true });
      };
      const { http, mcp, httpRows, mcpRows } = await both(script, { route: "support", messages: QUESTION });
      assert.equal(http.status, 200);
      const value = result(mcp).structuredContent ?? {};
      assert.deepEqual([value.model, value.attempts, value.failovers], ["backup", 2, 1]);
      assert.equal(value.text, (http.body.choices as { message: { content: string } }[])[0]?.message.content);
      assert.equal(mcpRows.length, 2);
      assert.deepEqual(mcpRows.map(comparable), httpRows.map(comparable));
      assert.deepEqual(mcpRows.map((row) => row.via), ["mcp:ask", "mcp:ask"]);
    });

    it("refuses an exhausted budget the same way, before any call: a 402 becomes an error result", async () => {
      const { http, mcp, httpRows, mcpRows } = await both(() => undefined, { route: "support", messages: QUESTION }, "poor");
      assert.equal(http.status, 402);
      assert.equal(mcp.status, 200);
      assert.equal(result(mcp).isError, true);
      const error = toolError(mcp);
      assert.equal(error.code, "budget_exhausted");
      assert.equal(error.status, 402);
      assert.equal(error.message, (http.body.error as { message: string }).message);
      assert.ok(Math.abs(Number(error.retryAfterSeconds) - Number(http.headers.get("retry-after"))) <= 1);
      assert.deepEqual([httpRows.length, mcpRows.length], [0, 0]);
      assert.equal(fake.requests.length, 0, "no call was started past the cap");
    });

    it("caps max_tokens at the route's cap, as the HTTP API does", async () => {
      const on = await stack();
      await ask(on, { route: "support", messages: QUESTION, max_tokens: 5_000 });
      assert.equal(fake.requests[0]?.body.max_tokens, 300);
    });
  });

  describe("what the key and the arguments may do", () => {
    it("refuses a route outside the key, and an unknown one naming only the key's routes", async () => {
      const on = await stack();
      const outside = await ask(on, { route: "other", messages: QUESTION }, { key: on.keys.support });
      assert.deepEqual(toolError(outside), { code: "route_not_allowed", message: 'this key may not use route "other"', status: 403 });
      const unknown = await ask(on, { route: "nope", messages: QUESTION }, { key: on.keys.support });
      assert.deepEqual(toolError(unknown), { code: "model_not_found", message: 'unknown route "nope"; routes this key may use: support', status: 404 });
      assert.equal(fake.requests.length, 0);
    });

    it("refuses arguments the tool doesn't define, and messages the HTTP API wouldn't take", async () => {
      const on = await stack();
      const smuggled = await ask(on, { route: "support", messages: QUESTION, tenant: "poor" });
      assert.equal(result(smuggled).isError, true);
      assert.match(result(smuggled).content[0]?.text ?? "", /Unrecognized key: "tenant"/);
      const tool = await ask(on, { route: "support", messages: [{ role: "tool", content: "x" }] });
      assert.equal(result(tool).isError, true);
      const targets = await ask(on, { route: "support", messages: QUESTION, targets: ["fake/backup"] });
      assert.equal(result(targets).isError, true);
      assert.equal(fake.requests.length, 0);
    });

    it("charges the key's tenant and the feature the arguments name, with that feature's budget", async () => {
      const on = await stack();
      const reply = await ask(on, { route: "support", messages: QUESTION, feature: "search" });
      // search may spend 50 micro-dollars a day; the hold for a 300-token answer is more.
      assert.equal(toolError(reply).code, "budget_exhausted");
      assert.match(String(toolError(reply).message), /search/);
      const billed = await ask(on, { route: "support", messages: QUESTION, feature: "inbox" }, { headers: { "x-failoverlm-feature": "ignored" } });
      assert.equal(result(billed).isError, undefined);
      assert.deepEqual([on.ledger.rows[0]?.tenant, on.ledger.rows[0]?.feature, on.ledger.rows[0]?.via], ["acme", "inbox", "mcp:ask"]);
    });

    it("isn't there for a key whose tool list leaves it out", async () => {
      const on = await stack();
      const reply = await ask(on, { route: "support", messages: QUESTION }, { key: on.keys.askless });
      assert.match((reply.body.error as { message: string }).message, /Tool ask not found/);
    });

    it("chooses the tier on a tiered route and says which, as the HTTP headers do", async () => {
      const on = await stack();
      const value = result(await ask(on, { route: "help", messages: [{ role: "user", content: "hi" }] })).structuredContent ?? {};
      assert.deepEqual([value.route, value.tier, value.model], ["help-fast", "fast", "primary"]);
      assert.deepEqual([on.ledger.rows[0]?.route, on.ledger.rows[0]?.tier?.tieredRoute, on.ledger.rows[0]?.via], ["help-fast", "help", "mcp:ask"]);
    });

    it("redacts personal data before the provider sees it, and puts it back in the answer", async () => {
      const on = await stack();
      fake.script("primary", { text: "I will write to <EMAIL_1> today." });
      const value = result(await ask(on, { route: "support", messages: [{ role: "user", content: "Mail me at asha@example.com" }] })).structuredContent ?? {};
      assert.ok(!JSON.stringify(fake.requests[0]?.body.messages).includes("asha@example.com"));
      assert.equal(value.text, "I will write to asha@example.com today.");
    });
  });

  describe("cancellation, records and traces", () => {
    it("stops the call and frees its hold when the client closes the connection", async () => {
      const on = await stack();
      fake.script("primary", { firstTokenDelayMs: 5_000 });
      const controller = new AbortController();
      const pending = ask(on, { route: "support", messages: QUESTION }, { signal: controller.signal });
      await until(() => (fake.requests.length === 1 ? true : undefined), "the provider call");
      controller.abort();
      await assert.rejects(pending);
      const line = await until(() => on.log.entries.find((entry) => entry.event === "chat")?.fields, "the chat line");
      assert.equal(line.outcome, "client_closed");
      await until(() => ([...on.store.counters.values()].every((counter) => counter.held === 0) ? true : undefined), "the hold to be freed");
      assert.equal(on.ledger.rows.length, 0, "no answer, no cost");
      const span = await rootSpan();
      assert.equal(span.attributes["failoverlm.outcome"], "abandoned");
    });

    it("logs the route, and counts an ask like the same HTTP request", async () => {
      const on = await stack();
      await ask(on, { route: "support", messages: QUESTION });
      const request = await until(() => on.log.entries.find((entry) => entry.event === "request")?.fields, "the request line");
      assert.deepEqual([request.path, request.route, request.status], ["/mcp", "support", 200]);
      const span = await rootSpan();
      assert.deepEqual([span.attributes["failoverlm.outcome"], span.attributes["failoverlm.sli"]], ["ok", "good"]);
      exporter.reset();
      // A refusal the caller caused is excluded, as on the HTTP API.
      await ask(on, { route: "other", messages: QUESTION }, { key: on.keys.support });
      const refused = await rootSpan();
      assert.deepEqual([refused.attributes["failoverlm.outcome"], refused.attributes["failoverlm.sli"]], ["forbidden", "excluded"]);
    });

    it("puts the attempts under the /mcp span, and links the caller's trace without joining it", async () => {
      const on = await stack();
      const caller = { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7" };
      const reply = await ask(on, { route: "support", messages: QUESTION }, { meta: { traceparent: `00-${caller.traceId}-${caller.spanId}-01` } });
      const root = await rootSpan();
      assert.equal(root.kind, SpanKind.SERVER);
      assert.deepEqual([root.attributes["mcp.method.name"], root.attributes["gen_ai.tool.name"], root.attributes["failoverlm.route"]], ["tools/call", "ask", "support"]);
      const attempts = exporter.getFinishedSpans().filter((span: ReadableSpan) => span.parentSpanContext?.spanId === root.spanContext().spanId);
      assert.ok(attempts.length >= 1, "the attempt spans are children of POST /mcp");
      // Our own trace, pointing at the caller's: a caller can't pick our trace id or force our sampling (ADR 0007).
      assert.notEqual(root.spanContext().traceId, caller.traceId);
      assert.equal(root.parentSpanContext, undefined);
      assert.deepEqual(
        root.links.map((link) => [link.context.traceId, link.context.spanId, link.attributes?.["failoverlm.link"]]),
        [[caller.traceId, caller.spanId, "mcp_caller"]],
      );
      // The result names our trace, so the caller can find it.
      assert.equal(result(reply).structuredContent?.traceId, root.spanContext().traceId);
      assert.equal(on.ledger.rows[0]?.traceId, root.spanContext().traceId);
    });

    it("ignores a traceparent that isn't one", async () => {
      const on = await stack();
      for (const traceparent of ["junk", `00-${"0".repeat(32)}-${"0".repeat(16)}-01`, `00-${"A".repeat(32)}-${"b".repeat(16)}-01`]) {
        exporter.reset();
        await ask(on, { route: "support", messages: QUESTION }, { meta: { traceparent } });
        assert.deepEqual((await rootSpan()).links, []);
      }
    });
  });
});
