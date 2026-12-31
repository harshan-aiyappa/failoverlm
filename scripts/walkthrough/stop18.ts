/**
 * Walkthrough, Stop 18 (routing by task difficulty, v1.1 slice D1, ADR 0010):
 * how the heuristic scores a request, how a tiered route turns the score into
 * one of two ordinary routes, where the choice is recorded, and who may pick
 * the tier instead of the scorer.
 *
 *   node scripts/walkthrough/stop18.ts
 *
 * No Docker, no Ollama: the real scorer, config and gateway, with the fake
 * provider standing in for both tiers. What the tiers are worth on real
 * models (how often the fast one is right, at what latency) is D0's table:
 * docs/measurements/2026-12-29-routing-tiers.md and `npm run measure:curve`.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createGatewayServer, TIER_HEADER, TIER_ROUTE_HEADER } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig, resolveRoute } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { createMoney } from "../../src/money/money.ts";
import { chooseTier } from "../../src/routing/difficulty/choose.ts";
import { heuristicScore } from "../../src/routing/difficulty/heuristic.ts";
import { createHealth } from "../../src/routing/health.ts";
import { createKeyAuth } from "../../src/security/keys.ts";
import { createRateLimiter } from "../../src/security/rate-limit.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

const EASY = "How do I reset my password?";
const HARD =
  "Delivery is free for orders of ₹999 or more after discounts; otherwise it costs ₹60. A cart comes to ₹1,150 and has a 15% coupon. " +
  "What does the customer pay in total, including delivery?";

console.log("== 1. The heuristic: four signals, weighted (src/routing/difficulty/heuristic.ts), no model call");
const samples: [string, string][] = [
  ["a plain question", EASY],
  ["a policy question", "Can I get a refund on an annual plan if I cancel after two months?"],
  ["a calculation in the helpdesk's words", HARD],
  ["asks for reasoning", "Explain why my invoice total changed between March and April."],
  ["code", "My webhook handler is ```def handle(e): return e['id']``` and it fails on refunds. Why?"],
  ["Hindi, same calculation", "₹1,150 की कार्ट पर 15% कूपन है; ₹999 से ऊपर डिलीवरी मुफ़्त है, वरना ₹60। कुल कितना देना होगा?"],
];
for (const [label, text] of samples) {
  const { score, signals } = heuristicScore(text);
  const flags = [signals.asksForReasoning ? "reasoning" : "", signals.hasCode ? "code" : ""].filter(Boolean).join("+") || "-";
  console.log(
    `  ${label.padEnd(38)} words ${String(signals.words).padStart(3)}  numbers ${signals.numbers}  step words ${signals.stepWords}  ${flags.padEnd(9)} → ${score.toFixed(3)} ${score >= 0.5 ? "strong" : "fast"}`,
  );
}
console.log("  (at the default threshold 0.5. Asking for reasoning or showing code is worth 0.1 at most, so on its own it stays fast;");
console.log("  the Hindi line keeps its numbers but loses the step words, because the word list is English. Both are known limits,");
console.log("  and why the weights are a baseline for D0's curve to judge, not a tuned scorer.)");
console.log("");

const fake = await startFakeProvider();
const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl } },
    routes: {
      help: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" } } },
      picky: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" }, override: true } },
      "help-fast": { maxOutputTokens: 150, targets: [{ provider: "fake", model: "small" }, { provider: "fake", model: "small-backup" }] },
      "help-strong": { maxOutputTokens: 600, deadlineMs: 120_000, targets: [{ provider: "fake", model: "thinker", reasoning: "none" }] },
    },
    prices: { "fake/small": free, "fake/small-backup": free, "fake/thinker": free },
    money: { shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: { acme: { dailyMicros: 1_000_000 } } },
    auth: { cacheMs: 0 },
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);

console.log("== 2. A tiered route is two ordinary routes and a rule (src/config.ts resolveRoute, src/routing/difficulty/choose.ts)");
const help = resolveRoute(config, "help");
if (help?.difficulty === undefined) throw new Error("help should be tiered");
console.log(`  help → fast: ${help.difficulty.fast.name} (cap ${help.difficulty.fast.maxOutputTokens}), strong: ${help.difficulty.strong.name} (cap ${help.difficulty.strong.maxOutputTokens}), threshold ${help.difficulty.threshold}, override ${help.difficulty.override}`);
for (const text of [EASY, HARD]) {
  const decision = chooseTier(help.difficulty, text);
  console.log(`  chooseTier("${text.slice(0, 30)}…") → ${decision.tier} via ${decision.scorer}, score ${decision.difficulty}, ${decision.scorerMs} ms to score`);
}
console.log(`  with a preset (an override or a repair) → ${chooseTier(help.difficulty, EASY, { tier: "strong", by: "override" }).tier}, no score`);
console.log("");

const log = memoryLogger();
const ledger = createMemoryLedger();
const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }) });
const keyStore = createMemoryKeyStore();
const gateway = createGatewayServer({ config, log, chat, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() } });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const keys = {
  help: (await keyStore.create({ tenant: "acme", routes: ["help"] })).key,
  picky: (await keyStore.create({ tenant: "acme", routes: ["picky"] })).key,
  chooser: (await keyStore.create({ tenant: "acme", routes: ["help", "picky"], mayChooseTier: true })).key,
};
const ask = (route: string, content: string, key: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify({ model: route, messages: [{ role: "user", content }] }),
  });

try {
  console.log("== 3. Through the gateway: the caller names `help`; the tier's own chain, cap and settings are used");
  for (const [label, text] of [
    ["easy", EASY],
    ["hard", HARD],
  ] as const) {
    fake.reset();
    ledger.rows.length = 0;
    const res = await ask("help", text, keys.help);
    await res.json();
    const sent = fake.requests[0];
    const row = ledger.rows[0];
    console.log(`  ${label}: HTTP ${res.status}, ${TIER_HEADER}: ${res.headers.get(TIER_HEADER)}, ${TIER_ROUTE_HEADER}: ${res.headers.get(TIER_ROUTE_HEADER)}`);
    console.log(`        upstream model ${sent?.model}, max_tokens ${String(sent?.body.max_tokens)}, reasoning_effort ${String((sent?.raw as Record<string, unknown>).reasoning_effort ?? "(not sent)")}`);
    console.log(`        ledger row: route ${row?.route}, tier ${JSON.stringify(row?.tier)}`);
  }
  fake.reset();
  ledger.rows.length = 0;
  fake.script("small", { status: 503 }, { status: 503 });
  await (await ask("help", EASY, keys.help)).json();
  console.log(`  a failover inside the fast tier: upstream ${fake.requests.map((r) => r.model).join(" → ")}; it never jumps tiers`);
  console.log("");

  console.log("== 4. What a caller can't do");
  const refusal = async (res: Response) => `${res.status} ${((await res.json()) as { error?: { code: string } }).error?.code}`;
  console.log(`  name a tier's route directly (key for help, model help-strong): ${await refusal(await ask("help-strong", EASY, keys.help))}`);
  console.log(`  pick the tier on a route that doesn't allow it:                ${await refusal(await ask("help", EASY, keys.chooser, { [TIER_HEADER]: "strong" }))}`);
  console.log(`  pick it with a key not made with --choose-tier:                ${await refusal(await ask("picky", EASY, keys.picky, { [TIER_HEADER]: "strong" }))}`);
  ledger.rows.length = 0;
  const chosen = await ask("picky", EASY, keys.chooser, { [TIER_HEADER]: "strong" });
  await chosen.json();
  console.log(`  both allow it: HTTP ${chosen.status}, tier ${chosen.headers.get(TIER_HEADER)}, recorded as ${JSON.stringify(ledger.rows[0]?.tier)}`);
  console.log("  The score only picks between two routes the key already reaches through one name; it can't widen access.");
} finally {
  gateway.closeAllConnections();
  gateway.close();
  await fake.close();
}
