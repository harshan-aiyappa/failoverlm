/**
 * Walkthrough, Stop 14 (security, before the adversarial cases): what a key decides and
 * what it doesn't, the order the server checks things in, where the gateway
 * may connect, and personal data on a prompt run's repair path.
 *
 *   node scripts/walkthrough/stop14.ts
 *
 * Rerun after checkpoint 2, which changed parts 1, 2 and 6: refused keys are
 * limited per address, the cache drops its least recently used entry, the rate
 * is taken before the body, and the config refusals grew.
 *
 * One process, no Docker: the fake provider and the real gateway server, key
 * checks, rate limiter, prompt runner, registry and chat handler, with the
 * in-memory key store and money. None of the adversarial cases is in here.
 */
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { checkOutput } from "../../src/checks/output-checks.ts";
import type { ModelOutput, OutputSpec } from "../../src/checks/types.ts";
import { ConfigError, parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { createMoney } from "../../src/money/money.ts";
import { loadPrompts } from "../../src/prompts/registry.ts";
import { createPromptRunner } from "../../src/prompts/runner.ts";
import { createHealth } from "../../src/routing/health.ts";
import { egressProblems } from "../../src/security/egress.ts";
import { KEY_PREFIX, createKeyAuth } from "../../src/security/keys.ts";
import { createRateLimiter } from "../../src/security/rate-limit.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

const ENV = { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
const randomKey = () => KEY_PREFIX + randomBytes(32).toString("base64url");

console.log("== 1. Key lookups (the key check on its own, no HTTP; the second argument is the caller's address)");
{
  const store = createMemoryKeyStore();
  const auth = createKeyAuth({ store }); // the defaults: 5 s cache, 10,000 entries, 30 refused keys a minute per address
  const { key } = await store.create({ tenant: "acme" });
  const GOOD = "203.0.113.7";
  for (let i = 0; i < 3; i++) await auth.check(`Bearer ${key}`, GOOD);
  console.log(`  a good key checked 3 times               → ${store.lookups} store lookup (cached 5 s)`);
  let before = store.lookups;
  const answers = new Map<string, number>();
  for (let i = 0; i < 10_000; i++) {
    const check = await auth.check(`Bearer ${randomKey()}`, "198.51.100.9");
    const label = check.ok ? "200" : String(check.status);
    answers.set(label, (answers.get(label) ?? 0) + 1);
  }
  const counted = [...answers].map(([status, count]) => `${count.toLocaleString("en")}× ${status}`).join(", ");
  console.log(`  10,000 made-up keys from one address    → ${store.lookups - before} store lookups; answers ${counted}: the rest are refused without a lookup`);
  const again = store.lookups;
  await auth.check(`Bearer ${key}`, GOOD);
  console.log(`  the good key again                       → ${store.lookups - again} lookups: still cached`);
  // Spread over many addresses (or behind a proxy that hides them), the limit can't bite; the cache drops the least recently used entry.
  before = store.lookups;
  for (let i = 0; i < 10_000; i++) {
    await auth.check(`Bearer ${randomKey()}`, `10.${(i >> 8) & 255}.${i & 255}.1`);
    if (i % 1_000 === 0) await auth.check(`Bearer ${key}`, GOOD);
  }
  console.log(`  10,000 junk keys from 10,000 addresses, the good key in use between them → ${(store.lookups - before).toLocaleString("en")} lookups (one per junk key)`);
  store.down = true;
  const down = await auth.check(`Bearer ${key}`, GOOD);
  console.log(`  then the store goes down                 → good key ${down.ok ? "accepted: in use, so never the entry evicted" : `${down.status} ${down.code}`}`);
  store.down = false;
  const lower = await auth.check(`bearer ${key}`, GOOD);
  console.log(`  "bearer" in lower case                   → ${lower.ok ? "accepted" : `${lower.status} ${lower.code}`}\n`);
}

const fake = await startFakeProvider();
const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl } },
    routes: {
      support: { maxOutputTokens: 300, targets: [{ provider: "fake", model: "m" }] },
      premium: { targets: [{ provider: "fake", model: "expensive" }] },
      "internal-eval": { targets: [{ provider: "fake", model: "m" }] },
    },
    prices: { "fake/m": free, "fake/expensive": free },
    money: {
      shadowPrice: { id: "output-only", inputMicrosPerMTok: 0, outputMicrosPerMTok: 600_000 },
      tenants: { acme: { dailyMicros: 1_000_000, features: { summarise: { dailyMicros: 100 } } } },
    },
    auth: { cacheMs: 5_000 },
  },
  ENV,
);
const keyStore = createMemoryKeyStore();
const log = memoryLogger();
const ledger = createMemoryLedger();
const chat = createChatHandler({ env: {}, health: createHealth(), money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }) });
const registry = await loadPrompts(fileURLToPath(new URL("../../prompts/", import.meta.url)));
/** The placeholder checks, recording the text they were given. */
const seen: ModelOutput[] = [];
const recordingCheck = (output: ModelOutput, spec: OutputSpec) => {
  seen.push(output);
  return checkOutput(output, spec);
};
const gateway = createGatewayServer({
  config,
  log,
  chat,
  prompts: { registry, run: createPromptRunner({ chat, check: recordingCheck }) },
  auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 5_000 }), limiter: createRateLimiter() },
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const post = async (path: string, key: string, body: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers }, body });
  const reply = (await res.json()) as { error?: { code: string | null; message: string } };
  return { status: res.status, code: reply.error?.code ?? null, message: reply.error?.message ?? "" };
};
const chatBody = (model = "support") => JSON.stringify({ model, messages: [{ role: "user", content: "What is your refund policy?" }] });

console.log("== 2. The order of checks: key → rate limit → body → JSON → route → tenant");
{
  const { key } = await keyStore.create({ tenant: "acme", routes: ["support"], ratePerMinute: 3 });
  const bad: number[] = [];
  for (let i = 0; i < 5; i++) bad.push((await post("/v1/chat/completions", key, "{not json")).status);
  const unknown: number[] = [];
  for (let i = 0; i < 5; i++) unknown.push((await post("/v1/chat/completions", key, chatBody("nope"))).status);
  fake.script("m", ...Array.from({ length: 4 }, () => ({ text: "Within 14 days." })));
  const good: number[] = [];
  for (let i = 0; i < 4; i++) good.push((await post("/v1/chat/completions", key, chatBody())).status);
  console.log(`  a key allowed 3 a minute: 5 bodies that aren't JSON → ${bad.join(" ")}; 5 unknown routes → ${unknown.join(" ")}`);
  console.log(`  then 4 good requests → ${good.join(" ")}: every request counts against the key's rate, bad ones too`);
  const big = JSON.stringify({ model: "support", messages: Array.from({ length: 5 }, () => ({ role: "user", content: "x".repeat(195_000) })) });
  const t = performance.now();
  const over = await post("/v1/chat/completions", key, big);
  console.log(`  over its rate, with a ${Math.round(big.length / 1000)} KB body → ${over.status} ${over.code}, before the body was read (${Math.round(performance.now() - t)} ms)\n`);
}

console.log("== 3. What a key scoped to one route can learn");
{
  const { key } = await keyStore.create({ tenant: "acme", routes: ["support"] });
  let r = await post("/v1/chat/completions", key, chatBody("premium"));
  console.log(`  model "premium" → ${r.status} ${r.code}`);
  r = await post("/v1/chat/completions", key, chatBody("nope"));
  console.log(`  model "nope"    → ${r.status} ${r.code}: ${r.message}`);
  r = await post("/v1/prompts/run", key, JSON.stringify({ prompt: "nope", route: "support", variables: { x: "y" } }));
  console.log(`  prompt "nope"   → ${r.status} ${r.code}: ${r.message}\n`);
}

console.log("== 4. Who picks the feature (summarise is capped at 100 µ$; a hold here is 180 µ$)");
{
  const { key } = await keyStore.create({ tenant: "acme", routes: ["support"] });
  fake.reset();
  fake.script("m", { text: "A summary." });
  let r = await post("/v1/chat/completions", key, chatBody(), { "x-failoverlm-feature": "summarise" });
  console.log(`  feature summarise → ${r.status} ${r.code}`);
  r = await post("/v1/chat/completions", key, chatBody(), { "x-failoverlm-feature": "anything-else" });
  console.log(`  same key, same request, feature anything-else → ${r.status}: the key fixes the tenant, the caller picks the feature\n`);
}

console.log("== 5. Personal data on a prompt run's repair path (route default: personalData redact)");
{
  const { key } = await keyStore.create({ tenant: "acme", routes: ["support"] });
  const ticket = "Charged twice. Reach me at priya.sharma@example.com or +91 98765 43210.";
  fake.reset();
  const sentBefore = fake.requests.length;
  fake.script(
    "m",
    { text: 'Sure! {"category":"billing","priority":"high","wants_refund":true,"summary":"Charged twice; call <PHONE_1> or mail <EMAIL_1>"}' },
    { text: '{"category":"billing","priority":"high","wants_refund":true,"summary":"Charged twice; call <PHONE_1> or mail <EMAIL_1>"}' },
  );
  const r = await post("/v1/prompts/run", key, JSON.stringify({ prompt: "ticket-triage@3", route: "support", variables: { ticket_text: ticket } }));
  const sent = JSON.stringify(fake.requests.slice(sentBefore).map((request) => request.body));
  const leaked = ["priya.sharma@example.com", "98765 43210"].filter((value) => sent.includes(value));
  console.log(`  HTTP ${r.status} after ${fake.requests.length - sentBefore} calls; real values the provider received across both: ${leaked.length === 0 ? "none" : leaked.join(", ")}`);
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
  const modelSummary = "Charged twice; call <PHONE_1> or mail <EMAIL_1>";
  const checked = (JSON.parse(seen.at(-1)?.text ?? "{}") as { summary?: string }).summary ?? "";
  console.log(`  the model wrote: ${JSON.stringify(modelSummary)} (${words(modelSummary)} words)`);
  console.log(`  the checks got:  ${JSON.stringify(checked)} (${words(checked)} words, by the eval's count)\n`);
}

gateway.closeAllConnections();
gateway.close();
await fake.close();

console.log("== 6. Config the gateway refuses at startup");
{
  try {
    const open = parseConfig({ server: { host: "0.0.0.0", port: 8080 }, providers: { fake: { baseUrl: "http://127.0.0.1:8787/v1" } }, routes: { default: { targets: [{ provider: "fake", model: "m" }] } } }, {});
    console.log(`  listen on 0.0.0.0 with no auth → accepted (host ${open.server.host}, keys off): anyone who can reach it names their own tenant`);
  } catch (error) {
    console.log(`  listen on 0.0.0.0 with no auth → refused: ${error instanceof ConfigError ? error.problems.join("; ") : String(error)}`);
  }
  for (const url of [
    "http://169.254.169.254/v1",
    "http://2852039166/v1",
    "http://metadata.google.internal/v1",
    "http://[::ffff:169.254.169.254]/v1",
    "http://[fd00:ec2::254]/v1",
  ]) {
    const problems = egressProblems({ p: { baseUrl: url } }, undefined);
    console.log(`  provider ${url.padEnd(36)} → ${problems.length === 0 ? "accepted" : "refused"} (host as parsed: ${new URL(url).hostname})`);
  }
}
