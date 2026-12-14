/**
 * `npm run money:rebuild` (src/money/rebuild.ts) against a real Valkey and Postgres (docker compose
 * up -d): counters set from the ledger, holds in flight left alone, and the double count checkpoint 2
 * found (11 Dec 2026): a row in the ledger before the rebuild, settled after it, was counted twice.
 * Each test has its own tenant and key prefix; the ledger schema is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Valkey } from "iovalkey";
import pg from "pg";
import type { MoneyConfig } from "../src/config.ts";
import { createValkeyBudgetStore, scopesFor, utcDay } from "../src/money/budget-store.ts";
import type { BudgetStore, Scope } from "../src/money/budget-store.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";
import type { AttemptRow, Ledger } from "../src/money/ledger.ts";
import { rebuildBudgets } from "../src/money/rebuild.ts";
import { TEST_DATABASE_URL, TEST_VALKEY_URL, skipUnlessReachable } from "./helpers/stores.ts";

const skip = (await skipUnlessReachable(TEST_VALKEY_URL, "Valkey")) || (await skipUnlessReachable(TEST_DATABASE_URL, "Postgres"));
const SCHEMA = `test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const DAY = utcDay(Date.now());
const DAY_START = Date.parse(`${DAY}T00:00:00Z`);

describe("money:rebuild", { skip }, () => {
  let store: BudgetStore;
  let ledger: Ledger;
  let raw: Valkey;
  const prefixes: string[] = [];
  before(async () => {
    store = createValkeyBudgetStore({ url: TEST_VALKEY_URL });
    await store.ping();
    ledger = createPostgresLedger({ url: TEST_DATABASE_URL, schema: SCHEMA });
    await ledger.migrate();
    raw = new Valkey(TEST_VALKEY_URL);
  });
  after(async () => {
    for (const prefix of prefixes) {
      const keys = await raw.keys(`${prefix}*`);
      if (keys.length > 0) await raw.del(...keys);
    }
    await store.close();
    await ledger.close();
    raw.disconnect();
    const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.end();
  });

  /** A tenant of its own (with optional feature caps), its key prefix and its scopes. */
  const setup = (features: Record<string, number> = {}) => {
    const tenant = `t${randomUUID().slice(0, 8)}`;
    const prefix = `fl:test:${randomUUID()}:`;
    prefixes.push(prefix);
    const money: MoneyConfig = {
      shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      budgetBasis: "shadow",
      tenants: { [tenant]: { dailyMicros: 100_000, features: Object.fromEntries(Object.entries(features).map(([name, dailyMicros]) => [name, { dailyMicros }])) } },
      inputMargin: 0.2,
      holdGraceMs: 30_000,
      offlineAllowanceMicros: 1_000,
      offlineWindowMs: 3_600_000,
    };
    const scopes = (feature?: string): Scope[] =>
      scopesFor(prefix, DAY_START, { name: tenant, dailyMicros: 100_000 }, feature === undefined ? undefined : { name: feature, dailyMicros: features[feature] ?? 0 });
    const rebuild = (dryRun = false) => rebuildBudgets({ store, ledger, money, day: DAY, prefix, dryRun });
    return { tenant, money, scopes, rebuild };
  };

  const row = (tenant: string, attemptId: string, shadowMicros: number, feature = "chat"): AttemptRow => ({
    attemptId,
    requestId: `req-${attemptId.slice(0, 8)}`,
    attemptNo: 1,
    tenant,
    feature,
    route: "r",
    provider: "fake",
    model: "m",
    inputTokens: 100,
    outputTokens: 50,
    usageSource: "exact",
    priceId: "free",
    costMicros: 0,
    shadowPriceId: "ref",
    shadowMicros,
    budgetBasis: "shadow",
    budgetDay: DAY,
    holdMicros: 700,
    outcome: "ok",
    detail: "stop",
    startedAt: new Date(),
    endedAt: new Date(),
  });
  const NOW = Date.now();
  const hold = (micros = 700, expiresAtMs = NOW + 60_000) => ({ id: randomUUID(), micros, nowMs: NOW, expiresAtMs });

  it("sets spent from the ledger for the tenant and each capped feature, and leaves holds in flight alone", async () => {
    const { tenant, scopes, rebuild } = setup({ chat: 50_000 });
    // Two answered attempts whose settles never landed (settle_failed), so the counters say 0.
    await ledger.record(row(tenant, randomUUID(), 300, "chat"));
    await ledger.record(row(tenant, randomUUID(), 200, "search"));
    await ledger.record(row("not-in-config", randomUUID(), 5));
    // One request still in flight: held, no row yet.
    const inFlight = hold();
    assert.deepEqual(await store.reserve(scopes("chat"), inFlight), { ok: true });

    const result = await rebuild();
    assert.deepEqual(
      result.scopes.map(({ scope, before, ledger: total, attempts }) => [scope.label, before, total, attempts]),
      [
        [`tenant ${tenant}`, 0, 500, 2],
        [`feature ${tenant}/chat`, 0, 300, 1],
      ],
    );
    assert.deepEqual(result.unknownTenants, ["not-in-config"]);
    const [tenantScope, chatScope] = scopes("chat");
    assert.deepEqual(await store.read(tenantScope?.key ?? ""), { spent: 500, held: 700 });
    assert.deepEqual(await store.read(chatScope?.key ?? ""), { spent: 300, held: 700 });

    // The request in flight settles as usual afterwards.
    assert.equal(await store.settle(scopes("chat"), inFlight, 100, NOW + 1_000), true);
    assert.deepEqual(await store.read(tenantScope?.key ?? ""), { spent: 600, held: 0 });
    assert.deepEqual(await store.read(chatScope?.key ?? ""), { spent: 400, held: 0 });
  });

  it("a row in the ledger before the rebuild, settled after it, is counted once (the checkpoint 2 double count)", async () => {
    const { tenant, scopes, rebuild } = setup();
    const answered = hold();
    await store.reserve(scopes(), answered);
    await ledger.record(row(tenant, answered.id, 250)); // ledger first, then settle: the rebuild runs in between
    await rebuild();
    const key = scopes()[0]?.key ?? "";
    assert.deepEqual(await store.read(key), { spent: 250, held: 0 }, "the rebuild counted it and released its hold");
    assert.equal(await store.settle(scopes(), answered, 250, NOW + 1_000), false, "the late settle reports that it didn't count");
    assert.deepEqual(await store.read(key), { spent: 250, held: 0 });
  });

  it("an expired, swept hold whose row is in the ledger isn't counted again by its late settle", async () => {
    const { tenant, scopes, rebuild } = setup();
    const slow = hold(700, NOW + 1_000);
    await store.reserve(scopes(), slow);
    await store.reserve(scopes(), { id: randomUUID(), micros: 1, nowMs: NOW + 2_000, expiresAtMs: NOW + 60_000 }); // sweeps it
    await ledger.record(row(tenant, slow.id, 250));
    await rebuild();
    assert.equal(await store.settle(scopes(), slow, 250, NOW + 3_000), false);
    assert.deepEqual(await store.read(scopes()[0]?.key ?? ""), { spent: 250, held: 1 });
  });

  it("a settle that landed before the rebuild isn't counted again, and a second run changes nothing", async () => {
    const { tenant, scopes, rebuild } = setup();
    const done = hold();
    await store.reserve(scopes(), done);
    await ledger.record(row(tenant, done.id, 250));
    assert.equal(await store.settle(scopes(), done, 250, NOW + 1_000), true);
    const key = scopes()[0]?.key ?? "";
    for (let run = 1; run <= 2; run++) {
      const [only] = (await rebuild()).scopes;
      assert.deepEqual([only?.before, only?.ledger], [250, 250], `run ${run}`);
      assert.deepEqual(await store.read(key), { spent: 250, held: 0 }, `run ${run}`);
    }
  });

  it("a dry run changes nothing: not the counter, not the holds", async () => {
    const { tenant, scopes, rebuild } = setup();
    const answered = hold();
    await store.reserve(scopes(), answered);
    await ledger.record(row(tenant, answered.id, 250));
    const [only] = (await rebuild(true)).scopes;
    assert.deepEqual([only?.before, only?.ledger], [0, 250]);
    const key = scopes()[0]?.key ?? "";
    assert.deepEqual(await store.read(key), { spent: 0, held: 700 });
    assert.equal(await store.settle(scopes(), answered, 250, NOW + 1_000), true, "still open, so its settle counts");
  });

  it("marks every counted hold when the ids go to Valkey in more than one piece", async () => {
    const { tenant, scopes, rebuild } = setup();
    const holds = Array.from({ length: 2_500 }, () => hold(10));
    for (const each of holds) await store.reserve(scopes(), each);
    for (const each of holds) await ledger.record(row(tenant, each.id, 4));
    await rebuild();
    const key = scopes()[0]?.key ?? "";
    assert.deepEqual(await store.read(key), { spent: 10_000, held: 0 });
    for (const each of [holds[0], holds[1_999], holds[2_000], holds[2_499]]) {
      assert.ok(each !== undefined);
      assert.equal(await store.settle(scopes(), each, 4, NOW + 1_000), false, "a hold from every piece is marked");
    }
    assert.equal(await raw.zcard(`${key}:exp`), 0);
  });
});
