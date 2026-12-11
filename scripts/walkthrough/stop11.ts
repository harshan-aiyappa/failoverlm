/**
 * Walkthrough, Stop 11 (the ledger): what a row holds, how it is priced, and
 * how the counters are rebuilt from it.
 *
 *   docker compose up -d valkey postgres
 *   node scripts/walkthrough/stop11.ts
 *
 * Real Postgres and Valkey. Each run uses its own Postgres schema (dropped at
 * the end) and its own Valkey key prefix (the keys expire on their own), so
 * the gateway's real ledger and counters are never touched.
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { ConfigError, parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { createValkeyBudgetStore, scopesFor, utcDay } from "../../src/money/budget-store.ts";
import type { AttemptRow, Ledger } from "../../src/money/ledger.ts";
import { createPostgresLedger } from "../../src/money/ledger.ts";
import { createMoney } from "../../src/money/money.ts";
import { costMicros } from "../../src/money/prices.ts";
import { rowsFromLog } from "../../src/money/replay.ts";
import { createHealth } from "../../src/routing/health.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";

const VALKEY_URL = process.env.FAILOVERLM_VALKEY_URL ?? "redis://127.0.0.1:6390";
const DATABASE_URL = process.env.FAILOVERLM_DATABASE_URL ?? "postgres://failoverlm@127.0.0.1:5442/failoverlm";
const RUN = randomUUID().slice(0, 8);
const SCHEMA = `stop11_${RUN}`;
const PREFIX = `fl:stop11:${RUN}:`;
const SHADOW = { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };

const store = createValkeyBudgetStore({ url: VALKEY_URL });
const pgLedger = createPostgresLedger({ url: DATABASE_URL, schema: SCHEMA });
await store.ping();
await pgLedger.migrate();
const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${SCHEMA}` });
await db.connect();

const today = utcDay(Date.now());
function row(fields: Partial<AttemptRow> = {}): AttemptRow {
  const inputTokens = fields.inputTokens ?? 555;
  const outputTokens = fields.outputTokens ?? 160;
  // 0 for impossible counts, so section 2 reaches Postgres (costMicros itself would throw first).
  const micros = inputTokens >= 0 && outputTokens >= 0 ? costMicros(SHADOW, inputTokens, outputTokens) : 0;
  return {
    attemptId: randomUUID(),
    requestId: randomUUID(),
    attemptNo: 1,
    tenant: "acme",
    feature: "summarise",
    route: "default",
    provider: "fake",
    model: "m",
    inputTokens,
    outputTokens,
    usageSource: "exact",
    priceId: SHADOW.id,
    costMicros: micros,
    shadowPriceId: SHADOW.id,
    shadowMicros: micros,
    budgetBasis: "shadow",
    budgetDay: today,
    holdMicros: 698,
    outcome: "ok",
    detail: "stop",
    startedAt: new Date(),
    endedAt: new Date(),
    ...fields,
  };
}

try {
  console.log("== 1. A row is written once: the same attempt id again changes nothing");
  const first = row();
  console.log(`  record → ${await pgLedger.record(first)} · again → ${await pgLedger.record(first)} · again with cost 9,999 → ${await pgLedger.record({ ...first, costMicros: 9_999 })}`);
  const kept = await db.query<{ cost_micros: string }>("select cost_micros from attempts where attempt_id = $1", [first.attemptId]);
  console.log(`  stored cost_micros: ${kept.rows[0]?.cost_micros} (the different second write was dropped without a word)\n`);

  console.log("== 2. Postgres refuses impossible numbers itself (a third line, behind the parsers' checks and costMicros)");
  try {
    await pgLedger.record(row({ outputTokens: -5 }));
    console.log("  accepted (unexpected)\n");
  } catch (error) {
    console.log(`  -5 output tokens → ${(error as { code?: string }).code} ${(error as Error).message}\n`);
  }

  console.log("== 3. A thinking attempt: 160 output tokens, 150 of them reasoning");
  const thinker = row({ outputTokens: 160, reasoningTokens: 150 });
  await pgLedger.record(thinker);
  const columns = await db.query("select output_tokens, reasoning_tokens from attempts where attempt_id = $1", [thinker.attemptId]);
  console.log(`  stored: ${JSON.stringify(columns.rows[0])} (checkpoint 2: filled from the provider's count; the never-written cached column is gone)\n`);

  console.log("== 4. Rounding up per attempt, at the shadow price ($0.15 in / $0.60 out per million)");
  for (const [label, input, output, count] of [
    ["tiny (3 in, 10 out)", 3, 10, 1_000],
    ["typical (555 in, 160 out)", 555, 160, 1_000],
  ] as const) {
    const exact = (input * SHADOW.inputMicrosPerMTok + output * SHADOW.outputMicrosPerMTok) / 1_000_000;
    const recorded = costMicros(SHADOW, input, output);
    console.log(`  ${label} × ${count}: exact ${(exact * count).toFixed(0)} µ$, recorded ${recorded * count} µ$ (+${(((recorded - exact) / exact) * 100).toFixed(1)}%)`);
  }
  console.log();

  console.log("== 5. One query gives the counters' truth at both levels (grouping sets)");
  await pgLedger.record(row({ feature: "chat", inputTokens: 1_000, outputTokens: 500 }));
  for (const spend of await pgLedger.spendByScope(today, "shadow")) {
    console.log(`  ${spend.feature === undefined ? `tenant ${spend.tenant}` : `${spend.tenant}/${spend.feature}`}: ${spend.micros} µ$`);
  }
  console.log();

  // The rebuild script's own calls (scripts/money-rebuild.ts): read the ledger, read the counter, set it.
  const [scope] = scopesFor(PREFIX, Date.now(), { name: "racer", dailyMicros: 1_000_000 }, undefined);
  const rebuild = {
    read: async () => (await pgLedger.spendByScope(today, "shadow")).find((spend) => spend.tenant === "racer" && spend.feature === undefined)?.micros ?? 0,
    write: (micros: number) => store.setSpent(scope!, micros),
  };
  const attempt = async (micros: number) => {
    const id = randomUUID();
    await store.reserve([scope!], { id, micros: 500, nowMs: Date.now(), expiresAtMs: Date.now() + 60_000 });
    return {
      ledger: () => pgLedger.record(row({ tenant: "racer", inputTokens: 0, outputTokens: Math.round(micros / 0.6), shadowMicros: micros })),
      settle: () => store.settle([scope!], { id, micros: 500 }, micros, Date.now()),
    };
  };
  const counter = async () => (await store.read(scope!.key)).spent;

  console.log("== 6. money:rebuild racing a request that is finishing (each attempt spends 120 µ$)");
  const a = await attempt(120);
  await a.ledger();
  await a.settle();
  await rebuild.write(await rebuild.read());
  console.log(`  quiet:               ledger ${await rebuild.read()} · counter ${await counter()}`);

  const b = await attempt(120);
  const truthB = await rebuild.read(); // the rebuild reads the ledger…
  await b.ledger(); // …the request writes its row…
  await b.settle(); // …and settles…
  await rebuild.write(truthB); // …and the rebuild writes what it read
  console.log(`  row and settle land between the rebuild's read and write: ledger ${await rebuild.read()} · counter ${await counter()} (lost: the case the script's header names)`);
  await rebuild.write(await rebuild.read());

  const c = await attempt(120);
  await c.ledger(); // the row is in before the rebuild reads…
  await rebuild.write(await rebuild.read());
  await c.settle(); // …and the settle adds it again after the write
  console.log(`  row before the read, settle after the write:  ledger ${await rebuild.read()} · counter ${await counter()} (counted twice: not in the header)\n`);

  console.log("== 7. Postgres down at the end of 2 of 5 answers, then Valkey restarts and money:rebuild runs; then money:replay (checkpoint 2)");
  const fake = await startFakeProvider();
  const config = parseConfig(
    {
      providers: { fake: { baseUrl: fake.baseUrl } },
      routes: { default: { targets: [{ provider: "fake", model: "m" }] } },
      prices: { "fake/m": SHADOW },
      money: { shadowPrice: SHADOW, tenants: { outage: { dailyMicros: 1_000_000 } } },
    },
    { FAILOVERLM_VALKEY_URL: VALKEY_URL, FAILOVERLM_DATABASE_URL: DATABASE_URL },
  );
  let ledgerDown = false;
  const flaky: Ledger = {
    ...pgLedger,
    record: async (attemptRow) => {
      if (ledgerDown) throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5442"), { code: "ECONNREFUSED" });
      return pgLedger.record(attemptRow);
    },
  };
  const log = memoryLogger();
  const chat = createChatHandler({ env: {}, health: createHealth(), money: createMoney({ config: config.money as MoneyConfig, store, ledger: flaky, log, prefix: PREFIX }) });
  const gateway = createGatewayServer({ config, log, chat });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  for (let i = 0; i < 5; i++) {
    ledgerDown = i >= 3;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-failoverlm-tenant": "outage" },
      body: JSON.stringify({ model: "default", max_tokens: 200, messages: [{ role: "user", content: "Summarise the incident in three lines." }] }),
    });
    await res.text();
  }
  const [outageScope] = scopesFor(PREFIX, Date.now(), { name: "outage", dailyMicros: 1_000_000 }, undefined);
  const truth = (await pgLedger.spendByScope(today, "shadow")).find((spend) => spend.tenant === "outage" && spend.feature === undefined)?.micros ?? 0;
  const failed = log.entries.filter((entry) => entry.event === "ledger_write_failed");
  console.log(`  counter ${(await store.read(outageScope!.key)).spent} µ$ · ledger ${truth} µ$ · ledger_write_failed lines: ${failed.length}, each with the whole row (shadowMicros ${failed.map((entry) => entry.fields.shadowMicros).join(", ")})`);
  await store.setSpent(outageScope!, truth);
  console.log(`  rebuild alone: counter ${(await store.read(outageScope!.key)).spent} µ$: the 2 answers that live only in the log are no longer counted`);
  // What npm run money:replay does with the gateway's log file: read the lines back, write the rows, then rebuild.
  const logText = log.entries.map((entry) => JSON.stringify({ event: entry.event, ...entry.fields })).join("\n");
  const { rows: replayed } = rowsFromLog(logText);
  let written = 0;
  for (const replayedRow of replayed) if (await pgLedger.record(replayedRow)) written += 1;
  let again = 0;
  for (const replayedRow of rowsFromLog(logText).rows) if (await pgLedger.record(replayedRow)) again += 1;
  const after = (await pgLedger.spendByScope(today, "shadow")).find((spend) => spend.tenant === "outage" && spend.feature === undefined)?.micros ?? 0;
  await store.setSpent(outageScope!, after);
  console.log(`  replay, then rebuild: ${written} rows written (a second replay writes ${again}) · ledger ${after} µ$ · counter ${(await store.read(outageScope!.key)).spent} µ$`);
  gateway.close();
  await fake.close();
  console.log();

  console.log("== 8. Price ids: an id means one set of numbers, in one config and across deploys (checkpoint 2)");
  try {
    parseConfig(
      {
        providers: { fake: { baseUrl: "http://127.0.0.1:9/v1" } },
        routes: { default: { targets: [{ provider: "fake", model: "a" }, { provider: "fake", model: "b" }] } },
        prices: { "fake/a": { id: "std", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, "fake/b": { id: "std", inputMicrosPerMTok: 3_000_000, outputMicrosPerMTok: 15_000_000 } },
        money: { shadowPrice: SHADOW, tenants: { default: { dailyMicros: 1_000 } } },
      },
      { FAILOVERLM_VALKEY_URL: VALKEY_URL, FAILOVERLM_DATABASE_URL: DATABASE_URL },
    );
    console.log("  two targets, one id \"std\", prices 20× apart: config accepted (unexpected)");
  } catch (error) {
    console.log(`  two targets, one id "std", prices 20× apart: config refused: ${(error as ConfigError).problems.join("; ")}`);
  }
  await pgLedger.registerPrices([{ id: "std-2026-12", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }]);
  const changed = await pgLedger.registerPrices([{ id: "std-2026-12", inputMicrosPerMTok: 200_000, outputMicrosPerMTok: 800_000 }]);
  console.log(`  next deploy, same id, new numbers: the gateway won't start: ${changed.join("; ")}`);
} finally {
  await db.query(`drop schema ${SCHEMA} cascade`);
  await db.end();
  await pgLedger.close();
  await store.close();
}
