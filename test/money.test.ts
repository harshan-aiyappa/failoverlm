/**
 * The money orchestrator against in-memory stores: hold sizes, the order of
 * ledger and settle, and what happens when either store is down.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { ChatRequest } from "../src/api/chat-request.ts";
import { parseConfig, resolveRoute } from "../src/config.ts";
import type { MoneyConfig, ResolvedRoute } from "../src/config.ts";
import { jsonLogger, memoryLogger } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { rowsFromLog } from "../src/money/replay.ts";
import type { AttemptToReserve, Hold, Money } from "../src/money/money.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryBudgetStore, MemoryLedger } from "../src/testing/memory-money.ts";

const NOW = Date.UTC(2026, 11, 9, 12);
const ENV = { FAILOVERLM_VALKEY_URL: "redis://x", FAILOVERLM_DATABASE_URL: "postgres://x" };
const SHADOW = { id: "ref-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };

function setup(money: Record<string, unknown> = {}) {
  const config = parseConfig(
    {
      providers: { paid: { baseUrl: "http://127.0.0.1:1/v1" } },
      routes: { r: { maxOutputTokens: 1_000, deadlineMs: 20_000, targets: [{ provider: "paid", model: "m" }] } },
      prices: { "paid/m": { id: "paid-m-v1", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 } },
      money: {
        shadowPrice: SHADOW,
        tenants: { acme: { dailyMicros: 2_000, features: { search: { dailyMicros: 700 } } } },
        ...money,
      },
    },
    ENV,
  );
  return { route: resolveRoute(config, "r") as ResolvedRoute, money: config.money as MoneyConfig };
}

// 400 characters = 100 tokens + 4 for the message = 104 tokens; with the 20% margin (checkpoint 2), 124.8 → 125.
const SENT: ChatRequest = { model: "r", messages: [{ role: "user", content: "x".repeat(400) }], max_tokens: 1_000 };
const USAGE = { inputTokens: 104, outputTokens: 250, estimated: false };

describe("money", () => {
  let store: MemoryBudgetStore;
  let ledger: MemoryLedger;
  let log: ReturnType<typeof memoryLogger>;
  let money: Money;
  let route: ResolvedRoute;
  let clock = NOW;
  const build = (overrides: Record<string, unknown> = {}) => {
    const built = setup(overrides);
    route = built.route;
    money = createMoney({ config: built.money, store, ledger, log, now: () => clock });
  };
  const attempt = (extra: Partial<AttemptToReserve> = {}): AttemptToReserve => ({
    requestId: "req-1",
    attemptNo: 1,
    tenant: "acme",
    feature: "chat",
    route,
    target: route.targets[0]!,
    sent: SENT,
    ...extra,
  });
  const reserved = async (extra: Partial<AttemptToReserve> = {}): Promise<Hold> => {
    const reservation = await money.reserve(attempt(extra));
    assert.equal(reservation.status, "reserved", JSON.stringify(reservation));
    return (reservation as { hold: Hold }).hold;
  };
  const tenantCounter = () => store.counters.get("fl:budget:2026-12-09:t:acme");
  const events = (name: string) => log.entries.filter((entry) => entry.event === name).map((entry) => entry.fields);

  beforeEach(() => {
    store = createMemoryBudgetStore();
    ledger = createMemoryLedger();
    log = memoryLogger();
    clock = NOW;
    build();
  });

  it("holds the worst case: input estimate + 20%, and all of max_tokens, at the shadow price", async () => {
    const hold = await reserved();
    // 125 × $0.15/M + 1,000 × $0.60/M = 18.75 + 600 = 618.75 → 619 micro-dollars, rounded up.
    assert.equal(hold.micros, 619);
    assert.deepEqual(tenantCounter(), { spent: 0, held: 619 });
  });

  it("on budgetBasis 'cost', holds and counts at the target's own price", async () => {
    build({ budgetBasis: "cost", tenants: { acme: { dailyMicros: 10_000 } } });
    const hold = await reserved();
    assert.equal(hold.micros, 125 + 2_000); // 125 × $1/M + 1,000 × $2/M
    await hold.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    assert.deepEqual(tenantCounter(), { spent: 104 + 500, held: 0 });
  });

  it("settles by writing the ledger row first, then counting the shadow cost", async () => {
    const hold = await reserved();
    await hold.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    const [row] = ledger.rows;
    assert.ok(row !== undefined);
    assert.equal(row.attemptId, hold.attemptId);
    assert.deepEqual(
      [row.tenant, row.feature, row.route, row.provider, row.model, row.usageSource, row.budgetDay, row.outcome, row.detail],
      ["acme", "chat", "r", "paid", "m", "exact", "2026-12-09", "ok", "stop"],
    );
    assert.deepEqual([row.priceId, row.costMicros, row.shadowPriceId, row.shadowMicros, row.holdMicros], ["paid-m-v1", 604, "ref-2026-12", 166, 619]);
    assert.equal(row.reasoningTokens, undefined, "no reasoning count was reported, so none is recorded");
    // 104 × $0.15/M + 250 × $0.60/M = 15.6 + 150 = 165.6 → 166
    assert.deepEqual(tenantCounter(), { spent: 166, held: 0 });
  });

  it("settles or releases a hold once, however often it's asked; settling says what it counted", async () => {
    const hold = await reserved();
    assert.equal(await hold.settle({ usage: USAGE, outcome: "ok", detail: "stop" }), 166);
    assert.equal(await hold.settle({ usage: USAGE, outcome: "ok", detail: "stop" }), 0, "counted once");
    await hold.release();
    assert.equal(ledger.rows.length, 1);
    assert.equal(store.settles.length, 1);
  });

  it("bills counts it can't price at the hold's worst case, marked estimated and logged, and never throws", async () => {
    // The parsers drop untrusted usage, so this is the second line of defence. Before it, costMicros threw
    // out of settle(): no ledger row, and the whole hold stuck until it expired.
    build({ budgetBasis: "cost", tenants: { acme: { dailyMicros: 10_000 } } });
    const unpriceable = [
      { inputTokens: null, outputTokens: "2" },
      { inputTokens: -5, outputTokens: 1 },
      { inputTokens: 104, outputTokens: 2.5 },
    ];
    for (const [index, counts] of unpriceable.entries()) {
      const hold = await reserved({ attemptNo: index + 1 });
      await hold.settle({ usage: { ...counts, estimated: false } as unknown as typeof USAGE, outcome: "ok", detail: "stop" });
    }
    // 125 × $1/M + 1,000 × $2/M = 2,125 each: the hold, billed as it was reserved.
    assert.deepEqual(
      ledger.rows.map((row) => [row.inputTokens, row.outputTokens, row.usageSource, row.costMicros, row.holdMicros, row.detail]),
      Array(3).fill([125, 1_000, "estimated", 2_125, 2_125, "stop; usage unpriceable, billed at the hold"]),
    );
    assert.deepEqual(tenantCounter(), { spent: 3 * 2_125, held: 0 });
    assert.deepEqual(events("usage_unpriceable").map((fields) => [fields.inputType, fields.outputType]), [
      ["object", "string"],
      ["number", "number"],
      ["number", "number"],
    ]);
  });

  it("releases a hold with no ledger row when the attempt never answered", async () => {
    const hold = await reserved();
    await hold.release();
    assert.equal(ledger.rows.length, 0);
    assert.deepEqual(tenantCounter(), { spent: 0, held: 0 });
  });

  it("refuses an attempt the tenant's budget can't hold, naming the scope and when it resets", async () => {
    await reserved(); // 619 held
    await reserved(); // 1,238
    await reserved(); // 1,857
    const refused = await money.reserve(attempt());
    assert.deepEqual(refused, { status: "denied", scope: "tenant acme", resetsAt: Date.UTC(2026, 11, 10) });
    assert.deepEqual(tenantCounter(), { spent: 0, held: 1_857 });
    assert.equal(events("budget_denied").length, 1);
  });

  it("a feature with its own cap is refused by that cap, and nothing is held anywhere", async () => {
    await reserved({ feature: "search" }); // 619 of the feature's 700
    const refused = await money.reserve(attempt({ feature: "search" }));
    assert.equal(refused.status === "denied" && refused.scope, "feature acme/search");
    assert.deepEqual(tenantCounter(), { spent: 0, held: 619 });
  });

  it("with Valkey down, spends a small allowance (logged), then refuses", async () => {
    build({ offlineAllowanceMicros: 1_000 });
    store.down = true;
    const first = await reserved(); // 619 of 1,000
    assert.equal(events("budget_offline").length, 1);
    assert.deepEqual(await money.reserve(attempt()), { status: "unavailable" });
    assert.equal(events("budget_store_unavailable").length, 1);

    // Back up: the offline attempt only adds its spend (it was never held in Valkey).
    store.down = false;
    await first.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    assert.deepEqual(store.settles.at(-1), { holdId: first.attemptId, holdMicros: 0, actualMicros: 166 });
    await reserved();
  });

  it("keeps the offline allowance per hour: a store that comes back for one request doesn't reset it (checkpoint 2)", async () => {
    build({ offlineAllowanceMicros: 1_000 });
    store.down = true;
    await reserved(); // 619 of this hour's 1,000
    store.down = false;
    await reserved(); // the store answers once…
    store.down = true;
    assert.deepEqual(await money.reserve(attempt()), { status: "unavailable" }, "…and the allowance is still spent");
    clock = NOW + 3_600_000; // the next window
    await reserved();
    assert.deepEqual(
      events("budget_offline").map((fields) => fields.offlineMicros),
      [619, 619],
    );
  });

  it("charges a hold overrun in full and logs it: thinking a provider let run past max_tokens", async () => {
    const hold = await reserved({ sent: { ...SENT, max_tokens: 100 } }); // 79 held
    await hold.settle({ usage: { inputTokens: 104, outputTokens: 400, reasoningTokens: 300, estimated: false }, outcome: "ok", detail: "stop" });
    // 104 × $0.15/M + 400 × $0.60/M = 15.6 + 240 = 255.6 → 256
    assert.deepEqual(tenantCounter(), { spent: 256, held: 0 });
    assert.equal(ledger.rows[0]?.reasoningTokens, 300);
    const [overrun] = events("hold_overrun");
    assert.deepEqual([overrun?.holdMicros, overrun?.actualMicros, overrun?.maxTokens, overrun?.outputTokens, overrun?.reasoningTokens], [79, 256, 100, 400, 300]);
    const within = await reserved({ attemptNo: 2 });
    await within.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    assert.equal(events("hold_overrun").length, 1, "a settle inside its hold isn't an overrun");
  });

  it("with Postgres down, logs the row as ledger_write_failed and still settles", async () => {
    const hold = await reserved();
    ledger.down = true;
    await hold.settle({ usage: USAGE, outcome: "broken", detail: "upstream_stalled" });
    const [failed] = events("ledger_write_failed");
    assert.equal(failed?.attemptId, hold.attemptId);
    assert.equal(failed?.shadowMicros, 166);
    assert.equal(failed?.tenant, "acme");
    assert.deepEqual(tenantCounter(), { spent: 166, held: 0 });
  });

  it("replays ledger_write_failed lines into the ledger once, however often they're read (checkpoint 2)", async () => {
    const hold = await reserved({ prompt: { id: "ticket-triage", version: 2 }, suspicious: ["json_blob", "role_marker"] });
    ledger.down = true;
    await hold.settle({ usage: { ...USAGE, reasoningTokens: 40 }, outcome: "ok", detail: "stop" });
    // The log as the JSON-lines logger writes it, with the line twice and some noise around it.
    const line = log.entries
      .filter((entry) => entry.event === "ledger_write_failed")
      .map((entry) => JSON.stringify({ ts: "2026-12-09T12:00:01.000Z", event: entry.event, ...entry.fields }))
      .join("");
    const text = [JSON.stringify({ event: "chat", outcome: "ok" }), line, line, '{"event":"ledger_write_failed", broken', JSON.stringify({ event: "ledger_write_failed", attemptId: "nope" })].join("\n");
    const { rows, unreadable } = rowsFromLog(text);
    assert.equal(rows.length, 1, "the same attempt logged twice is one row");
    assert.deepEqual(unreadable.map((entry) => entry.line), [4, 5]);
    assert.match(unreadable[0]?.problem ?? "", /not JSON/);
    const [replayed] = rows;
    assert.deepEqual(
      [replayed?.attemptId, replayed?.tenant, replayed?.promptVersion, replayed?.suspicious, replayed?.shadowMicros, replayed?.holdMicros, replayed?.reasoningTokens, replayed?.startedAt instanceof Date],
      [hold.attemptId, "acme", 2, ["json_blob", "role_marker"], 166, 619, 40, true],
    );
    ledger.down = false;
    assert.equal(await ledger.record(replayed!), true);
    assert.equal(await ledger.record(replayed!), false, "a second replay writes nothing");
    assert.equal(ledger.rows.length, 1);
  });

  it("registers each price id once and refuses one reused with other numbers (checkpoint 2)", async () => {
    assert.deepEqual(await ledger.registerPrices([SHADOW, { id: "paid-m-v1", inputMicrosPerMTok: 1, outputMicrosPerMTok: 2 }]), []);
    assert.deepEqual(await ledger.registerPrices([SHADOW]), [], "the same numbers again are fine: every start registers them");
    assert.deepEqual(await ledger.registerPrices([{ ...SHADOW, outputMicrosPerMTok: 700_000 }]), [
      'price "ref-2026-12" was 150000 / 600000 µ$ per million tokens when first used; the config now says 150000 / 700000. A changed price needs a new id, so old rows keep their meaning',
    ]);
  });

  it("a settle that can't reach Valkey is logged; the hold is left to expire", async () => {
    const hold = await reserved();
    store.down = true;
    await hold.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    assert.equal(ledger.rows.length, 1);
    assert.equal(events("settle_failed")[0]?.attemptId, hold.attemptId);
    assert.equal(events("settle_failed")[0]?.step, "settle");
  });

  it("a failed settle or release is named settle_failed on its JSON line, with which of the two it was", async () => {
    // The memory logger keeps the name apart from the fields, so only the real JSON line shows a field
    // replacing the name: before the fix, both lines below said "settle" and "release" (FAILURES.md).
    const lines: string[] = [];
    const logged = createMoney({ config: setup().money, store, ledger, log: jsonLogger((line) => lines.push(line)), now: () => clock });
    const holdFor = async (requestId: string) => {
      const reservation = await logged.reserve(attempt({ requestId }));
      assert.equal(reservation.status, "reserved", JSON.stringify(reservation));
      return (reservation as { hold: Hold }).hold;
    };
    const settling = await holdFor("req-settle");
    const releasing = await holdFor("req-release");
    store.down = true;
    await settling.settle({ usage: USAGE, outcome: "ok", detail: "stop" });
    await releasing.release();
    const failed = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.event === "settle_failed");
    assert.deepEqual(
      failed.map((entry) => [entry.requestId, entry.step, entry.attemptId]),
      [
        ["req-settle", "settle", settling.attemptId],
        ["req-release", "release", releasing.attemptId],
      ],
    );
  });

  it("an attempt with less max_tokens left (a continuation) holds less", async () => {
    const hold = await reserved({ sent: { ...SENT, max_tokens: 100 } });
    assert.equal(hold.micros, 79); // 125 × $0.15/M + 100 × $0.60/M = 78.75: the sum is rounded up once
  });
});
