/**
 * Walkthrough, Stop 10 (budgets and holds): what one request holds, what it
 * spends, what it gives back, and where the numbers can drift.
 *
 *   node scripts/walkthrough/stop10.ts
 *
 * One process: the fake provider, and the real gateway server, chat handler and
 * money code on free ports. Budgets use the in-memory store from src/testing,
 * which does what the placeholder Lua scripts do (before crash-safe holds), so
 * this runs without Docker. The last part calls that store directly to show
 * the two bugs crash-safe holds fix.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { scopesFor } from "../../src/money/budget-store.ts";
import { createMoney } from "../../src/money/money.ts";
import { createHealth } from "../../src/routing/health.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import type { Scenario } from "../../src/testing/fake-provider.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

const fake = await startFakeProvider();
const many = (scenario: Scenario): Scenario[] => Array.from({ length: 40 }, () => scenario);
fake.script("small", ...many({ tokenDelayMs: 80 }));
fake.script("down", ...many({ status: 503 }));
fake.script("slow", ...many({ firstTokenDelayMs: 3_000 }));
fake.script("quiet", ...many({ omitUsage: true }));
fake.script("thinker", ...many({ thoughtTokens: 150 }));
fake.script("gem-thinker", ...many({ thoughtTokens: 500, thoughtsBeyondMaxTokens: true }));
fake.script("flappy", ...many({}));

const paid = { id: "paid", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 4_000_000 };
const TENANT = { name: "acme", dailyMicros: 3_000 };
const FEATURE = { name: "summarise", dailyMicros: 1_500 };
const config = parseConfig(
  {
    providers: {
      fake: { baseUrl: fake.baseUrl },
      slowco: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 1_000 },
      gem: { baseUrl: fake.geminiBaseUrl, dialect: "gemini" },
    },
    routes: {
      small: { targets: [{ provider: "fake", model: "small" }] },
      down: { targets: [{ provider: "fake", model: "down" }] },
      slow: { targets: [{ provider: "slowco", model: "slow" }] },
      quiet: { targets: [{ provider: "fake", model: "quiet" }] },
      thinker: { targets: [{ provider: "fake", model: "thinker" }] },
      "gem-thinker": { targets: [{ provider: "gem", model: "gem-thinker" }] },
      flappy: { targets: [{ provider: "fake", model: "flappy" }] },
    },
    prices: Object.fromEntries(
      ["fake/small", "fake/down", "slowco/slow", "fake/quiet", "fake/thinker", "gem/gem-thinker", "fake/flappy"].map((name) => [name, paid]),
    ),
    money: {
      // The budget counts the shadow price (the default basis): $0.15 in / $0.60 out per million tokens.
      shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      tenants: {
        acme: { dailyMicros: TENANT.dailyMicros, features: { summarise: { dailyMicros: FEATURE.dailyMicros } } },
        flaky: { dailyMicros: 1_000_000 },
      },
    },
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);
const money = config.money as MoneyConfig;

const store = createMemoryBudgetStore();
const ledger = createMemoryLedger();
const log = memoryLogger();
const chat = createChatHandler({ env: {}, health: createHealth(), money: createMoney({ config: money, store, ledger, log }) });
const gateway = createGatewayServer({ config, log, chat });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

const [tenantScope, featureScope] = scopesFor("fl:", Date.now(), TENANT, FEATURE);
const counters = async (): Promise<string> => {
  const tenant = await store.read(tenantScope!.key);
  const feature = await store.read(featureScope!.key);
  return `acme spent ${tenant.spent} held ${tenant.held} · acme/summarise spent ${feature.spent} held ${feature.held}`;
};
const calls = (model: string) => fake.requests.filter((request) => request.model === model).length;
const lastRow = () => ledger.rows.at(-1);
const showRow = () => {
  const row = lastRow();
  if (row === undefined) return "no rows";
  return `row #${ledger.rows.length}: in ${row.inputTokens} out ${row.outputTokens} (${row.usageSource}) · cost ${row.costMicros} µ$ at "${row.priceId}" · shadow ${row.shadowMicros} µ$ (counted) · hold was ${row.holdMicros} µ$ · ${row.outcome}`;
};

interface Ask {
  route: string;
  tenant?: string;
  feature?: string;
  maxTokens?: number;
  content?: string;
  /** Read the counters this long after the response starts, while the answer is still coming. */
  peekAfterMs?: number;
}

async function ask({ route, tenant = "acme", feature = "summarise", maxTokens, content = "Say hello.", peekAfterMs }: Ask) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-failoverlm-tenant": tenant, "x-failoverlm-feature": feature },
    body: JSON.stringify({ model: route, stream: true, ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}), messages: [{ role: "user", content }] }),
  });
  let peek: string | undefined;
  if (peekAfterMs !== undefined) {
    await sleep(peekAfterMs);
    peek = await counters();
  }
  const text = await res.text();
  const error = /"code":"([a-z_]+)"/.exec(text)?.[1];
  return { status: res.status, retryAfter: res.headers.get("retry-after"), error, peek };
}

const outcome = (r: Awaited<ReturnType<typeof ask>>) => `HTTP ${r.status} · ${r.error ?? "answered"}${r.retryAfter !== null ? ` · Retry-After ${r.retryAfter}` : ""}`;

console.log("== 1. A short answer with max_tokens 200 (tenant acme, feature summarise; caps 3,000 / 1,500 µ$)");
let r = await ask({ route: "small", maxTokens: 200, peekAfterMs: 300 });
console.log(`  ${outcome(r)}`);
console.log(`  while streaming: ${r.peek}`);
console.log(`  after:           ${await counters()}`);
console.log(`  ${showRow()}\n`);

console.log("== 2. The same, with no max_tokens: the route's 1,024 is held (and sent upstream as max_tokens)");
r = await ask({ route: "small", peekAfterMs: 300 });
console.log(`  while streaming: ${r.peek}`);
console.log(`  after:           ${await counters()}`);
console.log(`  ${showRow()}\n`);

console.log("== 3. The provider answers 503 before any text: the hold is released, no ledger row");
const rowsBefore = ledger.rows.length;
r = await ask({ route: "down", maxTokens: 200 });
console.log(`  ${outcome(r)} · provider calls ${calls("down")} (the first try and one retry, each its own hold) · ledger rows ${rowsBefore} → ${ledger.rows.length}`);
console.log(`  ${await counters()}\n`);

console.log("== 4. First-token timeout (1 s; the model takes 3 s): the provider HAS the call, so it gets an estimated, input-only row (checkpoint 2)");
const rowsBefore4 = ledger.rows.length;
r = await ask({ route: "slow", maxTokens: 200 });
console.log(`  ${outcome(r)} · provider calls ${calls("slow")} · ledger rows ${rowsBefore4} → ${ledger.rows.length}`);
console.log(`  ${showRow()} · detail ${lastRow()?.detail}`);
console.log(`  ${await counters()}\n`);

console.log("== 5. The provider sends no usage: the row is the gateway's estimate, and says so");
r = await ask({ route: "quiet", maxTokens: 200 });
console.log(`  ${outcome(r)} · ${showRow()}\n`);

console.log("== 6. A thinking model, OpenAI-shaped (150 reasoning tokens counted inside completion_tokens, max_tokens 200)");
r = await ask({ route: "thinker", maxTokens: 200 });
console.log(`  ${outcome(r)} · ${showRow()}\n`);

console.log("== 7. A provider that lets thinking run past max_tokens (the fake's Gemini mode, scripted to: 500 thought tokens on top of a 200 max)");
const flakyScope = scopesFor("fl:", Date.now(), { name: "flaky", dailyMicros: 1_000_000 }, undefined)[0]!;
r = await ask({ route: "gem-thinker", tenant: "flaky", feature: "chat", maxTokens: 200 });
console.log(`  ${outcome(r)} · ${showRow()}`);
const gemRow = lastRow()!;
console.log(`  billed ${gemRow.shadowMicros} µ$ against a hold of ${gemRow.holdMicros} µ$: ${gemRow.shadowMicros > gemRow.holdMicros ? "MORE than the worst case" : "inside the hold"}`);
const overrun = log.entries.filter((line) => line.event === "hold_overrun").at(-1)?.fields;
console.log(`  hold_overrun logged: ${overrun === undefined ? "no" : `hold ${overrun.holdMicros} µ$, charged ${overrun.actualMicros} µ$, ${overrun.reasoningTokens} of ${overrun.outputTokens} output tokens were thinking`}\n`);

console.log("== 8. At the cap: acme's feature counter is set to 1,450 of 1,500 µ$; a 200-token hold is ~121 µ$");
await store.setSpent(featureScope!, 1_450);
const smallCalls = calls("small");
r = await ask({ route: "small", maxTokens: 200 });
console.log(`  ${outcome(r)} · provider calls ${smallCalls} → ${calls("small")}`);
const resets = new Date(Date.now() + Number(r.retryAfter) * 1_000).toISOString();
console.log(`  Retry-After ${r.retryAfter} s ≈ ${resets} (the next UTC midnight)`);
console.log(`  the same tenant, another feature (no cap of its own): ${outcome(await ask({ route: "small", feature: "chat", maxTokens: 200 }))}\n`);

console.log("== 9. Valkey flapping: the offline allowance is 1,000 µ$ an hour; a reachable reserve no longer resets it (checkpoint 2)");
let answered = 0;
let refused = 0;
for (const phase of ["down", "up", "down"] as const) {
  store.down = phase === "down";
  const tries = phase === "up" ? 1 : 12;
  let a = 0;
  let x = 0;
  for (let i = 0; i < tries; i++) {
    const result = await ask({ route: "flappy", tenant: "flaky", feature: "chat", maxTokens: 200 });
    if (result.status === 200) a++;
    else x++;
  }
  answered += phase === "down" ? a : 0;
  refused += x;
  console.log(`  store ${phase}: ${a} answered, ${x} refused${x > 0 ? " (503 budget_store_unavailable)" : ""}`);
}
store.down = false;
const offlineHolds = log.entries.filter((line) => line.event === "budget_offline").length;
console.log(`  answered while Valkey was down: ${answered} (offline holds logged: ${offlineHolds}), refused: ${refused}`);
console.log(`  flaky's counter now: spent ${(await store.read(flakyScope.key)).spent} µ$ · its ledger rows: ${ledger.rows.filter((row) => row.tenant === "flaky").length} (settles that failed while down: ${log.entries.filter((line) => line.event === "settle_failed").length})\n`);

console.log("== 10. The two bugs crash-safe holds fix, on the store directly (the memory store does what the placeholder Lua does)");
const now = Date.now();
const [crashScope] = scopesFor("fl:", now, { name: "crashy", dailyMicros: 10_000 }, undefined);
await store.reserve([crashScope!], { id: "hold-1", micros: 615, nowMs: now, expiresAtMs: now + 60_000 });
console.log(`  a. reserved hold-1 (615 µ$, expires in 60 s), then the process "dies": no settle, no release`);
console.log(`     any time later: held ${(await store.read(crashScope!.key)).held} µ$ (nothing reads expiresAtMs: it stays held for the rest of the day)`);
await store.reserve([crashScope!], { id: "hold-2", micros: 615, nowMs: now, expiresAtMs: now + 60_000 });
await store.settle([crashScope!], { id: "hold-2", micros: 615 }, 100, now);
await store.settle([crashScope!], { id: "hold-2", micros: 615 }, 100, now);
const after = await store.read(crashScope!.key);
console.log(`  b. reserved hold-2 (615 µ$) and settled it TWICE at 100 µ$ (a retried settle): spent ${after.spent}, held ${after.held}`);
console.log(`     the second settle freed hold-1's 615 µ$ as well (right: spent 100, and hold-1 gone only when it expires)`);

gateway.close();
await fake.close();
