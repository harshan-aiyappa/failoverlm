/**
 * The ledger against a real Postgres (docker compose up -d), in a schema of
 * its own that is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createPostgresLedger } from "../src/money/ledger.ts";
import type { AttemptRow, Ledger } from "../src/money/ledger.ts";
import { TEST_DATABASE_URL, skipUnlessReachable } from "./helpers/stores.ts";

const skip = await skipUnlessReachable(TEST_DATABASE_URL, "Postgres");
const SCHEMA = `test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

const row = (extra: Partial<AttemptRow> = {}): AttemptRow => ({
  attemptId: randomUUID(),
  requestId: "req-1",
  attemptNo: 1,
  tenant: "acme",
  feature: "chat",
  route: "r",
  provider: "fake",
  model: "m",
  inputTokens: 100,
  outputTokens: 50,
  usageSource: "exact",
  priceId: "p1",
  costMicros: 30,
  shadowPriceId: "ref",
  shadowMicros: 45,
  budgetBasis: "shadow",
  budgetDay: "2026-12-09",
  holdMicros: 700,
  outcome: "ok",
  detail: "stop",
  startedAt: new Date("2026-12-09T10:00:00Z"),
  endedAt: new Date("2026-12-09T10:00:02Z"),
  ...extra,
});

describe("the ledger in Postgres", { skip }, () => {
  let ledger: Ledger;
  let admin: pg.Client;
  before(async () => {
    ledger = createPostgresLedger({ url: TEST_DATABASE_URL, schema: SCHEMA });
    await ledger.migrate();
    await ledger.migrate(); // safe to run on every start
    admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
  });
  after(async () => {
    await ledger.close();
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.end();
  });

  it("writes an attempt once: a retried write of the same attempt changes nothing", async () => {
    const attempt = row();
    assert.equal(await ledger.record(attempt), true);
    assert.equal(await ledger.record({ ...attempt, costMicros: 999 }), false);
    const { rows } = await admin.query(`select cost_micros, budget_day::text as day from ${SCHEMA}.attempts where attempt_id = $1`, [attempt.attemptId]);
    assert.deepEqual(rows, [{ cost_micros: "30", day: "2026-12-09" }]);
  });

  it("records the prompt id and version of a prompt run, and leaves them empty otherwise", async () => {
    const run = row({ promptId: "ticket-triage", promptVersion: 2 });
    await ledger.record(run);
    const plain = row();
    await ledger.record(plain);
    const { rows } = await admin.query(`select attempt_id, prompt_id, prompt_version from ${SCHEMA}.attempts where attempt_id = any($1) order by prompt_id nulls last`, [
      [run.attemptId, plain.attemptId],
    ]);
    assert.deepEqual(
      rows.map((found: { prompt_id: string | null; prompt_version: number | null }) => [found.prompt_id, found.prompt_version]),
      [
        ["ticket-triage", 2],
        [null, null],
      ],
    );
  });

  it("records the tenant key and any suspicious-input flags (S6), with no flags as an empty list", async () => {
    const keyId = randomUUID();
    const flagged = row({ keyId, suspicious: ["instruction_phrase", "json_blob"] });
    await ledger.record(flagged);
    const plain = row();
    await ledger.record(plain);
    const { rows } = await admin.query(`select key_id, suspicious from ${SCHEMA}.attempts where attempt_id = any($1) order by key_id nulls last`, [[flagged.attemptId, plain.attemptId]]);
    assert.deepEqual(rows, [
      { key_id: keyId, suspicious: ["instruction_phrase", "json_blob"] },
      { key_id: null, suspicious: [] },
    ]);
  });

  it("records the request's trace id (S7) when tracing is on, and null when it's off", async () => {
    const traced = row({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
    await ledger.record(traced);
    const untraced = row();
    await ledger.record(untraced);
    const { rows } = await admin.query(`select trace_id from ${SCHEMA}.attempts where attempt_id = any($1) order by trace_id nulls last`, [[traced.attemptId, untraced.attemptId]]);
    assert.deepEqual(rows, [{ trace_id: "4bf92f3577b34da6a3ce929d0e0e4736" }, { trace_id: null }]);
  });

  it("records how a tiered route chose its tier (v1.1), and nulls on rows of routes without tiers", async () => {
    const tiered = row({ route: "help-strong", tier: { tieredRoute: "help", tier: "strong", scorer: "heuristic", difficulty: 0.612 } });
    const override = row({ route: "help-fast", tier: { tieredRoute: "help", tier: "fast", scorer: "override" } });
    const plain = row();
    for (const each of [tiered, override, plain]) await ledger.record(each);
    const { rows } = await admin.query(
      `select route, tiered_route, tier, scorer, difficulty from ${SCHEMA}.attempts where attempt_id = any($1) order by tier nulls last`,
      [[tiered.attemptId, override.attemptId, plain.attemptId]],
    );
    assert.deepEqual(rows, [
      { route: "help-fast", tiered_route: "help", tier: "fast", scorer: "override", difficulty: null },
      { route: "help-strong", tiered_route: "help", tier: "strong", scorer: "heuristic", difficulty: 0.612 },
      { route: plain.route, tiered_route: null, tier: null, scorer: null, difficulty: null },
    ]);
  });

  it("records how the request came in (v1.1): http unless it says mcp:<tool>, and nothing else", async () => {
    const viaMcp = row({ via: "mcp:ask" });
    const viaHttp = row();
    for (const each of [viaMcp, viaHttp]) await ledger.record(each);
    const { rows } = await admin.query(`select via from ${SCHEMA}.attempts where attempt_id = any($1) order by via`, [[viaMcp.attemptId, viaHttp.attemptId]]);
    assert.deepEqual(rows, [{ via: "http" }, { via: "mcp:ask" }]);
    await assert.rejects(ledger.record(row({ via: "carrier pigeon" })));
    await assert.rejects(ledger.record(row({ via: "mcp:" })));
  });

  it("records reasoning tokens, 0 when a provider doesn't say; the never-written cached column is gone (checkpoint 2)", async () => {
    const thinking = row({ outputTokens: 400, reasoningTokens: 300 });
    await ledger.record(thinking);
    const plain = row();
    await ledger.record(plain);
    const { rows } = await admin.query(`select reasoning_tokens from ${SCHEMA}.attempts where attempt_id = any($1) order by reasoning_tokens desc`, [[thinking.attemptId, plain.attemptId]]);
    assert.deepEqual(rows, [{ reasoning_tokens: 300 }, { reasoning_tokens: 0 }]);
    const columns = await admin.query("select column_name from information_schema.columns where table_schema = $1 and table_name = 'attempts'", [SCHEMA]);
    assert.ok(!columns.rows.some((column: { column_name: string }) => column.column_name === "cached_tokens"));
  });

  it("drops the cached column from a ledger made before checkpoint 2, and migrates it like a new one", async () => {
    const OLD = `${SCHEMA}_old`;
    await admin.query(`create schema ${OLD}; create table ${OLD}.attempts (
      attempt_id uuid primary key, request_id text not null, tenant_id text not null, feature text not null,
      budget_day date not null, cached_tokens int not null default 0)`);
    const old = createPostgresLedger({ url: TEST_DATABASE_URL, schema: OLD });
    try {
      await old.migrate();
      const columns = await admin.query("select column_name from information_schema.columns where table_schema = $1 and table_name = 'attempts'", [OLD]);
      const names = columns.rows.map((column: { column_name: string }) => column.column_name);
      assert.ok(!names.includes("cached_tokens"));
      assert.ok(names.includes("key_id") && names.includes("suspicious") && names.includes("via"));
      assert.deepEqual(await old.registerPrices([{ id: "p", inputMicrosPerMTok: 1, outputMicrosPerMTok: 2 }]), [], "the prices table was made too");
    } finally {
      await old.close();
      await admin.query(`drop schema if exists ${OLD} cascade`);
    }
  });

  it("registers each price id once, keeps its first numbers, and refuses the id reused with others (checkpoint 2)", async () => {
    const ref = { id: "ref-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };
    assert.deepEqual(await ledger.registerPrices([ref, { id: "paid-v1", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 }]), []);
    assert.deepEqual(await ledger.registerPrices([ref]), [], "every start registers the same numbers again");
    assert.deepEqual(await ledger.registerPrices([{ ...ref, outputMicrosPerMTok: 700_000 }]), [
      'price "ref-2026-12" was 150000 / 600000 µ$ per million tokens when first used; the config now says 150000 / 700000. A changed price needs a new id, so old rows keep their meaning',
    ]);
    const { rows } = await admin.query(`select price_id, input_micros_per_mtok, output_micros_per_mtok from ${SCHEMA}.prices order by price_id`);
    assert.deepEqual(rows, [
      { price_id: "paid-v1", input_micros_per_mtok: "1000000", output_micros_per_mtok: "2000000" },
      { price_id: "ref-2026-12", input_micros_per_mtok: "150000", output_micros_per_mtok: "600000" },
    ]);
  });

  it("refuses a row that would make money wrong: negative tokens or cost, unknown outcome", async () => {
    await assert.rejects(ledger.record(row({ outputTokens: -1 })));
    await assert.rejects(ledger.record(row({ costMicros: -5 })));
    await assert.rejects(ledger.record(row({ outcome: "fine" as AttemptRow["outcome"] })));
  });

  it("sums a day's spend per tenant and per feature, on either basis; adjustments count on real cost only", async () => {
    const day = "2026-12-01";
    const a = row({ budgetDay: day, feature: "chat", costMicros: 10, shadowMicros: 100 });
    await ledger.record(a);
    await ledger.record(row({ budgetDay: day, feature: "chat", costMicros: 20, shadowMicros: 200 }));
    await ledger.record(row({ budgetDay: day, feature: "search", costMicros: 30, shadowMicros: 300 }));
    await ledger.record(row({ budgetDay: day, tenant: "other", costMicros: 1, shadowMicros: 2 }));
    await ledger.record(row({ budgetDay: "2026-12-02", costMicros: 1_000, shadowMicros: 1_000 }));
    await admin.query(`insert into ${SCHEMA}.adjustments (attempt_id, delta_micros, reason) values ($1, -4, 'provider usage was lower')`, [a.attemptId]);

    const sorted = (list: { tenant: string; feature?: string; micros: number }[]) =>
      list.map((entry) => `${entry.tenant}/${entry.feature ?? "*"}=${entry.micros}`).sort();
    assert.deepEqual(sorted(await ledger.spendByScope(day, "shadow")), ["acme/*=600", "acme/chat=300", "acme/search=300", "other/*=2", "other/chat=2"]);
    assert.deepEqual(sorted(await ledger.spendByScope(day, "cost")), ["acme/*=56", "acme/chat=26", "acme/search=30", "other/*=1", "other/chat=1"]);
  });
});
