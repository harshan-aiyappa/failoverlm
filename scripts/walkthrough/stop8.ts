/**
 * Walkthrough, Stop 8 (when nothing answers): every way a first walk can end
 * with no answer, and the one error the caller gets for each.
 *
 *   node scripts/walkthrough/stop8.ts
 *
 * One process: the fake provider, and the real gateway server and chat handler
 * on free ports. Budgets use the in-memory store from src/testing (the real one
 * needs Valkey), so this runs without Docker. Breakers and retries use the
 * gateway's real defaults (a breaker needs 10 calls to trip).
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { createMoney } from "../../src/money/money.ts";
import { createHealth } from "../../src/routing/health.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import type { Scenario } from "../../src/testing/fake-provider.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

const fake = await startFakeProvider();
const many = (scenario: Scenario): Scenario[] => Array.from({ length: 40 }, () => scenario);
fake.script("x", ...many({ status: 400 }));
fake.script("free-a", ...many({ status: 503 }));
fake.script("paid-b", ...many({}));
fake.script("priced-c", ...many({}));
fake.script("r1", ...many({ status: 429, retryAfterSeconds: 5 }));
fake.script("s1", ...many({ status: 429 })); // a 429 with no Retry-After header
fake.script("d", ...many({ failMode: "error-event" }));
fake.script("e", ...many({ firstTokenDelayMs: 5_000 }));
fake.script("f", ...many({ firstTokenDelayMs: 5_000 }));
fake.script("g", ...many({ status: 503 }));

const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
const config = parseConfig(
  {
    providers: {
      fake: { baseUrl: fake.baseUrl },
      acct1: { baseUrl: fake.baseUrl },
      acct2: { baseUrl: fake.baseUrl },
      slow: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 1_000 },
      gone: { baseUrl: "http://127.0.0.1:9/v1" },
    },
    routes: {
      rejected: { targets: [{ provider: "fake", model: "x" }, { provider: "fake", model: "y" }] },
      "budget-mixed": { targets: [{ provider: "fake", model: "free-a" }, { provider: "fake", model: "paid-b" }] },
      "store-down": { targets: [{ provider: "fake", model: "priced-c" }] },
      "rate-limited": { targets: [{ provider: "acct1", model: "r1" }, { provider: "acct1", model: "r2" }] },
      "rate-limited-no-header": { targets: [{ provider: "acct2", model: "s1" }] },
      circuit: { targets: [{ provider: "fake", model: "d" }] },
      deadline: { deadlineMs: 1_800, targets: [{ provider: "slow", model: "e" }, { provider: "slow", model: "f" }] },
      mixed: { targets: [{ provider: "fake", model: "g" }, { provider: "gone", model: "h" }] },
    },
    prices: {
      "fake/x": free,
      "fake/y": free,
      "fake/free-a": free,
      // $10 per million output tokens: one call's worst case (1,024 out) is about 10,240 µ$.
      "fake/paid-b": { id: "paid", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 10_000_000 },
      "fake/priced-c": { id: "priced", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      "acct1/r1": free,
      "acct1/r2": free,
      "acct2/s1": free,
      "fake/d": free,
      "slow/e": free,
      "slow/f": free,
      "fake/g": free,
      "gone/h": free,
    },
    money: {
      shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      budgetBasis: "cost",
      // 0, so the first request with the store down shows the 503 (the real default is 1,000 µ$).
      offlineAllowanceMicros: 0,
      tenants: { default: { dailyMicros: 1_000_000 }, small: { dailyMicros: 500 } },
    },
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);

const store = createMemoryBudgetStore();
const log = memoryLogger();
const chat = createChatHandler({
  env: {},
  health: createHealth(),
  money: createMoney({ config: config.money as MoneyConfig, store, ledger: createMemoryLedger(), log }),
});
const gateway = createGatewayServer({ config, log, chat });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

const calls = (...models: string[]) => models.map((model) => `${model} ${fake.requests.filter((request) => request.model === model).length}`).join(", ");

async function ask(route: string, { tenant, stream = false }: { tenant?: string; stream?: boolean } = {}) {
  const started = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(tenant !== undefined ? { "x-failoverlm-tenant": tenant } : {}) },
    body: JSON.stringify({ model: route, stream, messages: [{ role: "user", content: "Say hello." }] }),
  });
  const body = (await res.json()) as { error?: { code: string; message: string } };
  return { res, body, ms: Math.round(performance.now() - started) };
}

function show({ res, body, ms }: Awaited<ReturnType<typeof ask>>, fakeCalls: string): void {
  console.log(`HTTP ${res.status} in ${ms} ms · code ${body.error?.code ?? "-"} · Retry-After ${res.headers.get("retry-after") ?? "-"} · ${res.headers.get("content-type")}`);
  console.log(`  message: ${body.error?.message ?? "(an answer)"}`);
  console.log(`  fake calls so far: ${fakeCalls}\n`);
}

console.log("== 1. rejected: x answers 400, y would answer");
show(await ask("rejected"), calls("x", "y"));

console.log("== 2. budget-mixed, tenant 'small' (500 µ$ a day): free-a answers 503 twice; paid-b's worst case is ~10,240 µ$");
show(await ask("budget-mixed", { tenant: "small" }), calls("free-a", "paid-b"));

console.log("== 3. store-down: the budget store is unreachable (allowance 0)");
store.down = true;
show(await ask("store-down"), calls("priced-c"));
store.down = false;

console.log("== 4. rate-limited: r1 answers 429 with Retry-After: 5; r2 is on the same account");
show(await ask("rate-limited"), calls("r1", "r2"));

console.log("== 5. rate-limited-no-header: s1 answers 429 with NO Retry-After");
show(await ask("rate-limited-no-header"), calls("s1"));
console.log("   ...asked again 1.2 s later, the account is still resting (before the fix, Retry-After said 1):");
await sleep(1_200);
show(await ask("rate-limited-no-header"), calls("s1"));

console.log("== 6. circuit: d breaks before any text, every time. 10 requests trip its breaker; then the 11th:");
for (let i = 0; i < 10; i++) await ask("circuit");
show(await ask("circuit"), calls("d"));

console.log("== 7. deadline: route deadline 1,800 ms; e and f take 5 s to start (first-token limit 1,000 ms)");
show(await ask("deadline"), calls("e", "f"));

console.log("== 8. mixed, streamed: g answers 503 twice; h's provider can't be reached");
show(await ask("mixed", { stream: true }), calls("g", "h"));

gateway.close();
await fake.close();
