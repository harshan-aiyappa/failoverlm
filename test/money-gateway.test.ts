/**
 * Budgets and the ledger through the gateway: a client → the gateway → the
 * fake provider, with in-memory stores (the real ones are tested on their own
 * in budget-holds.test.ts and ledger.test.ts).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import type { ChatHandler } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { createHealth } from "../src/routing/health.ts";
import { estimateInputTokens } from "../src/usage.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryBudgetStore, MemoryLedger } from "../src/testing/memory-money.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const ENV = { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
const QUESTION = [{ role: "user", content: "Tell me about foxes." }];
const REST = " brown fox jumps over the lazy dog.";
const price = (id: string, outputMicrosPerMTok: number) => ({ id, inputMicrosPerMTok: 0, outputMicrosPerMTok });

describe("money through the gateway", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  let store: MemoryBudgetStore;
  let ledger: MemoryLedger;
  let chat: ChatHandler;
  let money: MoneyConfig;
  const log = memoryLogger();

  before(async () => {
    fake = await startFakeProvider();
    const target = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
    const config = parseConfig(
      {
        providers: {
          fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 },
          // The same fake with a short first-token wait, for the timeout row.
          slow: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 200 },
        },
        routes: {
          "slow-pair": { maxOutputTokens: 100, targets: [{ provider: "slow", model: "primary" }, target("backup")] },
          pair: { maxOutputTokens: 100, targets: [target("primary"), target("backup")] },
          // After the free primary breaks, the dear target is over budget and the cheap one continues.
          priced: { maxOutputTokens: 100, targets: [target("free"), target("dear"), target("cheap")] },
          "dear-only": { maxOutputTokens: 100, targets: [target("free"), target("dear")] },
        },
        prices: {
          "fake/primary": price("primary-v1", 1_000_000),
          "fake/backup": price("backup-v1", 1_000_000),
          "fake/free": price("free", 0),
          "fake/dear": price("dear-v1", 1_000_000_000), // $1,000 per million output tokens: 100 tokens = $0.10
          "fake/cheap": price("cheap-v1", 10_000),
          "slow/primary": { id: "slow-v1", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 1_000_000 },
        },
        money: {
          shadowPrice: { id: "ref-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
          budgetBasis: "cost",
          tenants: {
            default: { dailyMicros: 1_000_000 },
            acme: { dailyMicros: 1_000_000, features: { search: { dailyMicros: 0 } } },
            small: { dailyMicros: 5_000 },
            broke: { dailyMicros: 0 },
          },
          offlineAllowanceMicros: 0,
        },
      },
      ENV,
    );
    money = config.money as MoneyConfig;
    gateway = createGatewayServer({ config, log, chat: (context) => chat(context) });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  });
  beforeEach(() => {
    store = createMemoryBudgetStore();
    ledger = createMemoryLedger();
    chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money: createMoney({ config: money, store, ledger, log }) });
  });
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  const ask = (route: string, payer: { tenant?: string; feature?: string } = {}, extra: Record<string, unknown> = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(payer.tenant !== undefined ? { "x-failoverlm-tenant": payer.tenant } : {}),
        ...(payer.feature !== undefined ? { "x-failoverlm-feature": payer.feature } : {}),
      },
      body: JSON.stringify({ model: route, stream: true, messages: QUESTION, ...extra }),
    });
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const sentTo = (model: string) => fake.requests.filter((request) => request.model === model).map((request) => request.body);
  /** Nothing is left held anywhere, and what's counted is exactly what the ledger says. */
  const assertBooksBalance = () => {
    for (const [key, counter] of store.counters) {
      assert.equal(counter.held, 0, `${key} still holds ${counter.held}`);
    }
    const tenants = new Set(ledger.rows.map((row) => row.tenant));
    for (const tenant of tenants) {
      const counted = [...store.counters].filter(([key]) => key.endsWith(`:t:${tenant}`)).reduce((sum, [, counter]) => sum + counter.spent, 0);
      const recorded = ledger.rows.filter((row) => row.tenant === tenant).reduce((sum, row) => sum + row.costMicros, 0);
      assert.equal(counted, recorded, `tenant ${tenant}: counters ${counted} vs ledger ${recorded}`);
    }
  };

  it("records one row per answered attempt, charged to the tenant and feature the headers name", async () => {
    const res = await ask("pair", { tenant: "acme", feature: "chat" });
    assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
    const [row] = ledger.rows;
    assert.equal(ledger.rows.length, 1);
    assert.deepEqual(
      [row?.tenant, row?.feature, row?.route, row?.model, row?.outcome, row?.detail, row?.usageSource, row?.priceId, row?.attemptNo],
      ["acme", "chat", "pair", "primary", "ok", "stop", "exact", "primary-v1", 1],
    );
    assert.equal(row?.outputTokens, 10);
    assert.equal(row?.costMicros, 10); // 10 tokens at $1 per million
    assert.equal(row?.requestId, res.headers.get("x-request-id"));
    assertBooksBalance();
  });

  it("charges a request without the headers to default / unspecified", async () => {
    await (await ask("pair")).text();
    assert.deepEqual([ledger.rows[0]?.tenant, ledger.rows[0]?.feature], ["default", "unspecified"]);
  });

  it("never asks a provider for more than the route's maxOutputTokens", async () => {
    await (await ask("pair", {}, { max_tokens: 5_000 })).text();
    await (await ask("pair", {}, { max_tokens: 40 })).text();
    await (await ask("pair")).text();
    assert.deepEqual(
      sentTo("primary").map((body) => body.max_tokens),
      [100, 40, 100],
    );
  });

  it("refuses a request its budget can't hold with 402 budget_exhausted and the reset time, before any provider is called", async () => {
    const res = await ask("pair", { tenant: "broke" });
    assert.equal(res.status, 402);
    const body = (await res.json()) as { error: { code: string; type: string; message: string } };
    assert.equal(body.error.code, "budget_exhausted");
    assert.equal(body.error.type, "budget_error");
    assert.match(body.error.message, /budget for tenant broke is used up; it resets at \d{4}-\d\d-\d\dT00:00:00\.000Z/);
    assert.ok(Number(res.headers.get("retry-after")) >= 1);
    assert.equal(fake.requests.length, 0);
    assert.equal(lines("chat").at(-1)?.outcome, "budget_exhausted");
  });

  it("a feature over its own cap is refused even when the tenant has room", async () => {
    const res = await ask("pair", { tenant: "acme", feature: "search" });
    assert.equal(res.status, 402);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /feature acme\/search/);
  });

  it("refuses an unknown tenant (403) and a malformed name (400)", async () => {
    const unknown = await ask("pair", { tenant: "nobody" });
    assert.equal(unknown.status, 403);
    assert.equal(((await unknown.json()) as { error: { code: string } }).error.code, "unknown_tenant");
    const malformed = await ask("pair", { tenant: "Acme Corp" });
    assert.equal(malformed.status, 400);
    assert.equal(((await malformed.json()) as { error: { code: string } }).error.code, "invalid_payer");
    assert.equal(fake.requests.length, 0);
  });

  it("an attempt that fails before its first token releases its hold and writes no row", async () => {
    fake.script("primary", { status: 400 });
    const res = await ask("pair");
    assert.equal(res.status, 400);
    assert.equal(ledger.rows.length, 0);
    assert.equal(store.settles.length, 1);
    assert.equal(store.settles[0]?.actualMicros, 0);
    assertBooksBalance();
  });

  it("an attempt cut at the first-token timeout gets an estimated, input-only row: the provider had the input (checkpoint 2)", async () => {
    fake.script("primary", { firstTokenDelayMs: 2_000 });
    const res = await ask("slow-pair");
    assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
    const input = estimateInputTokens(QUESTION);
    const [cut, answered] = ledger.rows;
    assert.deepEqual(
      [cut?.model, cut?.outcome, cut?.detail, cut?.usageSource, cut?.inputTokens, cut?.outputTokens, cut?.costMicros],
      ["primary", "broken", "first_token_timeout", "estimated", input, 0, input], // $1 per million input tokens
    );
    assert.equal(answered?.model, "backup");
    assertBooksBalance();
  });

  it("a provider that lets thinking run past max_tokens is charged what it reports, and the overrun is logged (checkpoint 2)", async () => {
    fake.script("primary", { thoughtTokens: 300, thoughtsBeyondMaxTokens: true });
    const res = await ask("pair");
    assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
    const [row] = ledger.rows;
    // 10 answer tokens + 300 thought tokens at $1 per million output tokens; the hold covered max_tokens (100).
    assert.deepEqual([row?.outputTokens, row?.reasoningTokens, row?.costMicros, row?.holdMicros], [310, 300, 310, 100]);
    const [overrun] = lines("hold_overrun");
    assert.deepEqual([overrun?.holdMicros, overrun?.actualMicros, overrun?.maxTokens, overrun?.reasoningTokens], [100, 310, 100, 300]);
    assertBooksBalance();
  });

  it("thinking inside max_tokens, as both APIs document, stays inside the hold (checkpoint 2)", async () => {
    fake.script("primary", { thoughtTokens: 50 });
    await (await ask("pair")).text();
    const [row] = ledger.rows;
    assert.deepEqual([row?.outputTokens, row?.reasoningTokens, row?.costMicros], [60, 50, 60]);
    assert.equal(lines("hold_overrun").length, 0);
  });

  it("after a mid-stream failover, each attempt is charged once: two rows, nothing held, nothing counted twice", async () => {
    fake.script("primary", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 10 });
    fake.script("backup", { text: REST });
    const res = await ask("pair", { tenant: "acme" });
    const events = parseSse(await res.text());
    assert.equal(textOf(events), DEFAULT_TEXT);
    assert.deepEqual(
      ledger.rows.map((row) => [row.model, row.outcome, row.detail, row.attemptNo]),
      [
        ["primary", "broken", "upstream_error_event", 1],
        ["backup", "ok", "stop", 2],
      ],
    );
    assert.equal(new Set(ledger.rows.map((row) => row.attemptId)).size, 2);
    assert.equal(new Set(ledger.rows.map((row) => row.requestId)).size, 1);
    assertBooksBalance();
  });

  it("a target the budget can't cover is passed over; a cheaper one continues the answer", async () => {
    fake.script("free", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 10 });
    fake.script("cheap", { text: REST });
    const res = await ask("priced", { tenant: "small" });
    const events = parseSse(await res.text());
    assert.equal(textOf(events), DEFAULT_TEXT);
    assert.deepEqual(streamContractProblems(events), []);
    assert.equal(sentTo("dear").length, 0);
    assert.deepEqual(
      lines("attempt").map((line) => [line.model, line.result]),
      [
        ["free", "answering"],
        ["dear", "skipped_budget"],
        ["cheap", "answering"],
      ],
    );
    assertBooksBalance();
  });

  it("one model rate-limited upstream: its hold is released, the next model is charged once, and each is held once", async () => {
    fake.script("primary", { status: 429, rateLimit: "upstream" });
    const res = await ask("pair");
    assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
    assert.deepEqual(ledger.rows.map((row) => [row.model, row.outcome]), [["backup", "ok"]]);
    assert.deepEqual(store.settles.map((settle) => settle.actualMicros), [0, 10]);
    assertBooksBalance();
  });

  it("one model rate-limited upstream: the next is still held to the budget, never called when it can't pay", async () => {
    fake.script("free", { status: 429, rateLimit: "upstream" });
    const res = await ask("dear-only", { tenant: "small" });
    assert.equal(res.status, 402);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "budget_exhausted");
    assert.equal(sentTo("dear").length, 0);
    assert.equal(ledger.rows.length, 0);
    assertBooksBalance();
  });

  it("when nobody the budget covers can continue, the answer ends where it broke, with budget_exhausted", async () => {
    fake.script("free", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 10 });
    const res = await ask("dear-only", { tenant: "small" });
    const events = parseSse(await res.text());
    assert.equal(res.status, 200);
    assert.equal(textOf(events), "The quick brown"); // everything that arrived, the held-back word included
    const last = chunksOf(events).at(-1) as { error?: { code: string; message: string } };
    assert.equal(last.error?.code, "budget_exhausted");
    assert.match(last.error?.message ?? "", /the budget for tenant small can't pay to continue it/);
    assert.ok(!events.some((event) => event.data === "[DONE]"));
    assert.equal(lines("chat").at(-1)?.outcome, "budget_exhausted");
    assert.equal(lines("chat").at(-1)?.brokeWith, "upstream_error_event");
    assert.deepEqual(ledger.rows.map((row) => row.outcome), ["broken"]);
    assertBooksBalance();
  });

  it("the same, for a client that asked for one JSON reply: 402", async () => {
    fake.script("free", { failAfterTokens: 3, failMode: "error-event", tokenDelayMs: 10 });
    const res = await ask("dear-only", { tenant: "small" }, { stream: false });
    assert.equal(res.status, 402);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "budget_exhausted");
  });

  it("with the budget store down and no allowance, refuses with 503 budget_store_unavailable", async () => {
    store.down = true;
    const res = await ask("pair");
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "budget_store_unavailable");
    assert.equal(fake.requests.length, 0);
  });

  it("with the ledger down, the client still gets its answer and the counters are still settled", async () => {
    ledger.down = true;
    const res = await ask("pair");
    assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
    assert.equal(lines("ledger_write_failed").length, 1);
    const [counter] = [...store.counters.values()];
    assert.deepEqual(counter, { spent: 10, held: 0 });
  });
});
