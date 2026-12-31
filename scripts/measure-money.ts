/**
 * Measures S4's numbers through the real gateway, the fake provider, Valkey
 * and Postgres (docker compose up -d). Each run uses its own Valkey key prefix
 * and Postgres schema; the schema is dropped at the end (--keep keeps it).
 *
 * Prices mirror design note 5, as a shadow price (the fake is free): a request is
 * ~100 tokens in ($0.0003) and 20–200 out ($0.0002–0.0020); the route allows
 * 370 out, so the worst case held per request is $0.00403. Calls take
 * 0.5–1.5 s. The cap is $0.10 a day.
 *
 * 1. Bursts against the cap: 150 requests at once, and spread over 15 s; then
 *    the same at 10× the requests (1,500). Started, refused (402), spend vs
 *    the cap, anything left held, counters vs ledger.
 * 2. After the budget is used up: one request at a time until the first 402,
 *    then 50 at once. How many of those 50 start.
 * 3. Charges after a mid-stream failover: 300 requests whose primary breaks
 *    after 1–9 tokens (4 ways, cycling) and a backup continues. Every attempt
 *    that answered must have exactly one ledger row, and the counters must
 *    equal the ledger.
 * 4. Attribution: every answered request in 1–3 has ledger rows naming tenant,
 *    feature and cost.
 * 5. Crash leak (before and after crash-safe holds), on the budget store directly:
 *    150 requests over 15 s of simulated time, 10% crash and never settle.
 *    What is still held once every hold's expiry has passed.
 * Plus the reserve round trip on its own (it sits before every first token).
 *
 *   npm run measure:money
 *   npm run measure:money -- --keep          (keep the ledger schema to query)
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { MoneyConfig } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { createValkeyBudgetStore, scopesFor } from "../src/money/budget-store.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";
import { createMoney } from "../src/money/money.ts";
import { costMicros } from "../src/money/prices.ts";
import { createHealth } from "../src/routing/health.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FailMode } from "../src/testing/fake-provider.ts";
import { estimateInputTokens } from "../src/usage.ts";

const { values } = parseArgs({ options: { keep: { type: "boolean", default: false } } });
const VALKEY_URL = process.env.FAILOVERLM_VALKEY_URL ?? "redis://127.0.0.1:6390";
const DATABASE_URL = process.env.FAILOVERLM_DATABASE_URL ?? "postgres://failoverlm@127.0.0.1:5442/failoverlm";

const RUN = randomUUID().slice(0, 8);
const PREFIX = `fl:measure:${RUN}:`;
const SCHEMA = `measure_${RUN}`;
const CAP = 100_000; // $0.10
const SHADOW = { id: "measure-lesson5", inputMicrosPerMTok: 3_000_000, outputMicrosPerMTok: 10_000_000 };
const PROMPT = [{ role: "user", content: "Summarise the incident report below in three lines. ".padEnd(384, "x") }];
const TENANTS = ["at-once", "spread", "at-once-10x", "spread-10x", "exhaust", "failover"] as const;

const store = createValkeyBudgetStore({ url: VALKEY_URL });
const ledger = createPostgresLedger({ url: DATABASE_URL, schema: SCHEMA });
await store.ping();
await ledger.migrate();
const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${SCHEMA}` });
await db.connect();

const fake = await startFakeProvider();
const target = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
const free = { id: "fake-free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 } },
    routes: {
      capped: { maxOutputTokens: 370, targets: [target("worker")] },
      failover: { maxOutputTokens: 370, targets: [target("primary"), target("backup")] },
    },
    prices: { "fake/worker": free, "fake/primary": free, "fake/backup": free },
    money: {
      shadowPrice: SHADOW,
      budgetBasis: "shadow",
      tenants: Object.fromEntries(TENANTS.map((name) => [name, { dailyMicros: name === "failover" ? 1_000_000_000 : name === "exhaust" ? 20_000 : CAP }])),
    },
  },
  { FAILOVERLM_VALKEY_URL: VALKEY_URL, FAILOVERLM_DATABASE_URL: DATABASE_URL },
);
const moneyConfig = config.money as MoneyConfig;
const HOLD = costMicros(SHADOW, Math.ceil(estimateInputTokens(PROMPT) * 1.1), 370);

const logs: { event: string; fields: LogFields }[] = [];
const log = (event: string, fields: LogFields = {}) => void logs.push({ event, fields });
const gateway = createGatewayServer({
  config,
  log,
  chat: createChatHandler({
    env: {},
    health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }),
    money: createMoney({ config: moneyConfig, store, ledger, log, prefix: PREFIX }),
  }),
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

/** Every answered request, for the attribution check. */
const answered: string[] = [];
async function post(route: string, tenant: string): Promise<number> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-failoverlm-tenant": tenant, "x-failoverlm-feature": "measure" },
    body: JSON.stringify({ model: route, stream: true, messages: PROMPT }),
  });
  const body = await res.text();
  if (res.status === 200 && body.includes("[DONE]")) answered.push(res.headers.get("x-request-id") ?? "");
  return res.status === 200 && !body.includes("[DONE]") ? -1 : res.status;
}

const words = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 ? "Word" : " word")).join("");
const between = (low: number, high: number) => low + Math.floor(Math.random() * (high - low + 1));
const tenantKey = (tenant: string) => scopesFor(PREFIX, Date.now(), { name: tenant, dailyMicros: 0 }, undefined)[0]?.key ?? "";
async function ledgerMicros(tenant: string): Promise<number> {
  const { rows } = await db.query<{ micros: string | null }>("select sum(shadow_micros) as micros from attempts where tenant_id = $1", [tenant]);
  return Number(rows[0]?.micros ?? 0);
}
/**
 * The gateway settles after the client has its answer, so a counter read the
 * instant the last response ends can still see that request's hold. Waits
 * (up to 2 s) for nothing to be held.
 */
async function settled(key: string): Promise<{ spent: number; held: number }> {
  for (let waited = 0; ; waited += 20) {
    const counter = await store.read(key);
    if (counter.held === 0 || waited >= 2_000) return counter;
    await sleep(20);
  }
}
const pct = (part: number, whole: number) => `${Math.round((100 * part) / whole)}%`;
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

// ---- 1. Bursts against the cap ----

const burstRows: string[][] = [["Arrivals", "Requests", "Started", "Refused (402)", "Other", "Spent (share of cap)", "Over the cap", "Left held", "Counters = ledger"]];
async function burst(tenant: string, requests: number, spreadMs: number, label: string): Promise<void> {
  fake.reset();
  fake.script("worker", ...Array.from({ length: requests }, () => ({ text: words(between(20, 200)), firstTokenDelayMs: between(500, 1_500) })));
  const statuses = await Promise.all(
    Array.from({ length: requests }, async () => {
      await sleep(Math.random() * spreadMs);
      return post("capped", tenant);
    }),
  );
  const counter = await settled(tenantKey(tenant));
  const spent = await ledgerMicros(tenant);
  const started = statuses.filter((status) => status === 200).length;
  const refused = statuses.filter((status) => status === 402).length;
  burstRows.push([
    label,
    String(requests),
    String(started),
    String(refused),
    String(requests - started - refused),
    `${usd(spent)} (${pct(spent, CAP)})`,
    usd(Math.max(0, spent - CAP)),
    usd(counter.held),
    counter.spent === spent ? "yes" : `no: ${counter.spent} vs ${spent}`,
  ]);
}
await burst("at-once", 150, 0, "All at once");
await burst("spread", 150, 15_000, "Over 15 s");
await burst("at-once-10x", 1_500, 0, "All at once, 10× requests");
await burst("spread-10x", 1_500, 15_000, "Over 15 s, 10× requests");

// ---- 2. After the budget is used up ----

fake.reset();
let sequential = 0;
for (let status = 200; status === 200 && sequential < 200; sequential++) {
  fake.script("worker", { text: words(between(20, 200)) });
  status = await post("capped", "exhaust");
  await settled(tenantKey("exhaust")); // each request fully counted before the next
}
const exhaustSpent = await ledgerMicros("exhaust");
fake.reset();
const after = await Promise.all(Array.from({ length: 50 }, () => post("capped", "exhaust")));
const exhaust = {
  started: sequential - 1,
  spent: exhaustSpent,
  room: 20_000 - exhaustSpent,
  startedAfter: after.filter((status) => status === 200).length,
  refusedAfter: after.filter((status) => status === 402).length,
};

// ---- 3. Charges after a mid-stream failover ----

fake.reset();
const MODES: FailMode[] = ["error-event", "end-early", "reset", "stall"];
const failoverLogsFrom = logs.length;
const failoverStatuses: number[] = [];
for (let batch = 0; batch < 30; batch++) {
  for (let i = 0; i < 10; i++) {
    const n = batch * 10 + i;
    fake.script("primary", { failAfterTokens: 1 + (n % 9), failMode: MODES[n % 4], tokenDelayMs: 5 });
    fake.script("backup", { continues: true });
  }
  failoverStatuses.push(...(await Promise.all(Array.from({ length: 10 }, () => post("failover", "failover")))));
}
const answeringByRequest = new Map<string, number>();
for (const entry of logs.slice(failoverLogsFrom)) {
  if (entry.event === "attempt" && entry.fields.result === "answering") {
    const id = String(entry.fields.requestId);
    answeringByRequest.set(id, (answeringByRequest.get(id) ?? 0) + 1);
  }
}
const { rows: perRequest } = await db.query<{ request_id: string; rows: string; attempts: string }>(
  "select request_id, count(*) as rows, count(distinct attempt_no) as attempts from attempts where tenant_id = 'failover' group by request_id",
);
let chargedTwice = 0;
let unrecorded = 0;
for (const [requestId, answeredAttempts] of answeringByRequest) {
  const found = perRequest.find((row) => row.request_id === requestId);
  if (found === undefined) unrecorded += 1;
  else if (Number(found.rows) > answeredAttempts || Number(found.rows) !== Number(found.attempts)) chargedTwice += 1;
  else if (Number(found.rows) < answeredAttempts) unrecorded += 1;
}
const upstreamAnswered = fake.requests.filter((request) => request.model === "primary" || request.model === "backup").length;
const failoverRows = perRequest.reduce((sum, row) => sum + Number(row.rows), 0);
const failoverCounter = await settled(tenantKey("failover"));
const failoverLedger = await ledgerMicros("failover");
const failover = {
  requests: failoverStatuses.length,
  ok: failoverStatuses.filter((status) => status === 200).length,
  chargedTwice,
  unrecorded,
  rows: failoverRows,
  answering: [...answeringByRequest.values()].reduce((sum, n) => sum + n, 0),
  upstreamCalls: upstreamAnswered,
  countersMatch: failoverCounter.spent === failoverLedger,
  held: failoverCounter.held,
};

// ---- 4. Attribution ----

const { rows: attributed } = await db.query<{ requests: string; incomplete: string }>(
  `select count(distinct request_id) filter (where request_id = any($1)) as requests,
          count(*) filter (where tenant_id = '' or feature = '' or cost_micros is null or shadow_micros is null) as incomplete
     from attempts`,
  [answered],
);
const attribution = { answered: answered.length, withRows: Number(attributed[0]?.requests ?? 0), incomplete: Number(attributed[0]?.incomplete ?? 0) };

// ---- 5. Crash leak, on the store directly (simulated time) ----

const crashScope = { key: `${PREFIX}crash`, capMicros: CAP, label: "tenant crash", keyExpiresAtMs: Date.now() + 3_600_000 };
const T0 = 1_000_000;
const DEADLINE_MS = 60_000;
type Step = { at: number; kind: "reserve" | "settle"; id: string; actual: number };
const steps: Step[] = [];
const crashedIds = new Set<string>();
for (let i = 0; i < 150; i++) {
  const at = T0 + Math.random() * 15_000;
  const id = randomUUID();
  steps.push({ at, kind: "reserve", id, actual: 0 });
  if (Math.random() < 0.1) {
    crashedIds.add(id);
    continue;
  }
  steps.push({ at: at + between(500, 1_500), kind: "settle", id, actual: costMicros(SHADOW, 96, between(20, 200)) });
}
steps.sort((a, b) => a.at - b.at);
const reservedIds = new Set<string>();
let crashStarted = 0;
for (const step of steps) {
  if (step.kind === "reserve") {
    const result = await store.reserve([crashScope], { id: step.id, micros: HOLD, nowMs: step.at, expiresAtMs: step.at + DEADLINE_MS + moneyConfig.holdGraceMs });
    if (result.ok) {
      reservedIds.add(step.id);
      crashStarted += 1;
    }
  } else if (reservedIds.has(step.id)) {
    await store.settle([crashScope], { id: step.id, micros: HOLD }, step.actual, step.at);
  }
}
// Long after every expiry: one more reserve gives the store its chance to sweep.
const late = T0 + 15_000 + DEADLINE_MS + moneyConfig.holdGraceMs + 60_000;
const sweep = await store.reserve([crashScope], { id: randomUUID(), micros: 1, nowMs: late, expiresAtMs: late + 1_000 });
const crashCounter = await store.read(crashScope.key);
const stuck = crashCounter.held - (sweep.ok ? 1 : 0);

// ---- The reserve round trip ----

const timingScope = { key: `${PREFIX}timing`, capMicros: Number.MAX_SAFE_INTEGER, label: "timing", keyExpiresAtMs: Date.now() + 3_600_000 };
const reserveMs: number[] = [];
for (let i = 0; i < 1_000; i++) {
  const id = randomUUID();
  const started = performance.now();
  await store.reserve([timingScope], { id, micros: HOLD, nowMs: Date.now(), expiresAtMs: Date.now() + 90_000 });
  reserveMs.push(performance.now() - started);
  await store.settle([timingScope], { id, micros: HOLD }, 100, Date.now());
}
reserveMs.sort((a, b) => a - b);
const quantile = (q: number) => (reserveMs[Math.min(reserveMs.length - 1, Math.floor(q * reserveMs.length))] ?? 0).toFixed(2);

// ---- Report ----

const table = (rows: string[][]) => {
  const [head, ...body] = rows;
  if (head === undefined) return "";
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...body.map((row) => `| ${row.join(" | ")} |`)].join("\n");
};
console.log(`# measure:money, ${new Date().toISOString()} (run ${RUN})\n`);
console.log(`Worst case held per request: ${usd(HOLD)}; cap ${usd(CAP)} a day; calls 0.5–1.5 s.\n`);
console.log("## 1. Bursts against the cap\n");
console.log(table(burstRows));
console.log(`\n## 2. After the budget is used up (cap ${usd(20_000)})\n`);
console.log(
  `One at a time: ${exhaust.started} started, then the next was refused with ${usd(exhaust.spent)} spent and ${usd(exhaust.room)} left (one worst case is ${usd(HOLD)}).`,
);
console.log(`Then 50 at once: ${exhaust.startedAfter} started, ${exhaust.refusedAfter} refused.`);
console.log("\n## 3. Charges after a mid-stream failover\n");
console.log(
  `${failover.requests} requests, ${failover.ok} answered in full. Charged twice: ${failover.chargedTwice}. Answered attempts with no row: ${failover.unrecorded}.`,
);
console.log(
  `Ledger rows ${failover.rows}; attempts that answered (gateway log) ${failover.answering}; upstream calls ${failover.upstreamCalls} (a call that broke before its first text reached the gateway gets no row). Counters = ledger: ${failover.countersMatch ? "yes" : "NO"}. Left held: ${usd(failover.held)}.`,
);
console.log("\n## 4. Attribution\n");
console.log(`Answered requests with ledger rows: ${attribution.withRows} of ${attribution.answered}. Rows missing tenant, feature or cost: ${attribution.incomplete}.`);
console.log("\n## 5. Crash leak (store only, simulated time)\n");
console.log(
  `150 requests over 15 s, 10% set to crash: ${crashStarted} reserved, ${[...crashedIds].filter((id) => reservedIds.has(id)).length} of those crashed (never settled). Still held after every expiry: ${usd(stuck)} (${pct(stuck, CAP)} of the cap).`,
);
console.log(`\nReserve round trip, 1,000 one at a time: p50 ${quantile(0.5)} ms, p95 ${quantile(0.95)} ms.`);

gateway.closeAllConnections();
gateway.close();
await fake.close();
await store.close();
await ledger.close();
if (!values.keep) await db.query(`drop schema ${SCHEMA} cascade`);
else console.log(`\nKept: schema ${SCHEMA} (drop schema ${SCHEMA} cascade; when done).`);
await db.end();
