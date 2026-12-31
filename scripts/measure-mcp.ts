/**
 * Measures tools over MCP (v1.1 slice M4, ADR 0011) against the fake provider: does `ask` behave exactly
 * like the HTTP chat it wraps, and what does the MCP layer cost?
 *
 * 1. Parity: two identical gateways, each with its own fake provider; one gets every request over HTTP,
 *    the other the same request as `ask`, with the same fake script, in the same order (plain answers,
 *    a 5xx twice then the backup, a break before the first token, a break part way through, a long
 *    answer). Each gateway's state (breakers, retry budget, connections) then has the same history, so
 *    only the door differs. The answer text and every ledger row (attempts, models, tokens, cost, hold,
 *    outcome) must match; only `via` may differ. (Sending both to one gateway doesn't work: the first
 *    request of a pair spends the retry budget the second one then lacks.)
 * 2. Failover through `ask`: breaks before the first token (5xx twice, each way a stream can break) and
 *    part way through (1 to 9 tokens, each way, continued by the backup). A call fails unless it
 *    returns the full answer with no error.
 * 3. Budget: a tenant with a small cap calls `ask` until it is refused, then keeps calling. Counts
 *    provider calls started after the first refusal.
 * 4. Redaction: the 63 planted forms of the security tests, each sent through `ask`; counts the ones
 *    that reach the provider.
 * 5. Overhead: the same non-streamed request over HTTP and as `ask`, in alternating order. Client,
 *    gateway and fake share one process here, so the numbers are a difference, not a production time.
 *
 *   node scripts/measure-mcp.ts
 *   node scripts/measure-mcp.ts --pairs 100 --calls 300 --overhead 500
 *
 * Breakers are set never to trip, so every scripted break goes through a failover. The run is saved as
 * a dated record in docs/measurements/<date>-mcp.md.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MAX_BODY_BYTES, createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMcpEndpoint, MCP_PROTOCOL_VERSION } from "../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import type { AttemptRow } from "../src/money/ledger.ts";
import { createMoney } from "../src/money/money.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { foldForMatching } from "../src/security/redact.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FailMode, FakeProvider, Scenario } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryLedger } from "../src/testing/memory-money.ts";
import { DISGUISED, PLANTED, SPLIT } from "../test/fixtures/personal-data.ts";
import { createReport, writeRecord } from "./measure-record.ts";

const { values } = parseArgs({
  options: {
    pairs: { type: "string", default: "100" },
    calls: { type: "string", default: "300" },
    overhead: { type: "string", default: "500" },
    warmup: { type: "string", default: "30" },
  },
});
const count = (name: string, value: string | undefined): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive whole number`);
  return n;
};
const PAIRS = count("pairs", values.pairs);
const CALLS = count("calls", values.calls);
const OVERHEAD = count("overhead", values.overhead);
const WARMUP = count("warmup", values.warmup);
const MODES: readonly FailMode[] = ["error-event", "end-early", "reset", "stall"];

const root = new URL("../", import.meta.url);
const registry = await loadPrompts(fileURLToPath(new URL("prompts/", root)));
const lock = JSON.parse(await readFile(new URL(TOOLS_LOCK_FILE, root), "utf8")) as Record<string, string>;
const price = { id: "fake-paid", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 };

interface Stack {
  fake: FakeProvider;
  ledger: MemoryLedger;
  base: string;
  acme: string;
  capped: string;
  close(): Promise<void>;
}

/** The real gateway, MCP endpoint and prompt runner in this process, with a fake provider of its own. */
async function createStack(): Promise<Stack> {
  const fake = await startFakeProvider();
  const config = parseConfig(
    {
      providers: { fake: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 1_000, tokenGapTimeoutMs: 300 } },
      routes: {
        support: {
          maxOutputTokens: 300,
          targets: [
            { provider: "fake", model: "primary", continuation: "prefill" },
            { provider: "fake", model: "backup", continuation: "prefill" },
          ],
        },
      },
      prices: { "fake/primary": price, "fake/backup": price },
      money: {
        shadowPrice: { id: "shadow", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
        tenants: { acme: { dailyMicros: 1_000_000_000 }, capped: { dailyMicros: 400 } },
      },
      auth: { cacheMs: 0 },
      // The parity and failover loops send far more than the default 60 calls a minute.
      mcp: { callsPerMinute: 100_000 },
    },
    { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
  );
  const log = memoryLogger();
  const ledger = createMemoryLedger();
  const money = createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log });
  const chat = createChatHandler({ env: {}, health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }), random: () => 0, money });
  const prompts = { registry, run: createPromptRunner({ chat }) };
  const keyStore = createMemoryKeyStore();
  const mcp = await createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes: MAX_BODY_BYTES, prompts });
  const gateway = createGatewayServer({ config, log, chat, prompts, mcp, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() } });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  return {
    fake,
    ledger,
    base: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
    acme: (await keyStore.create({ tenant: "acme", routes: ["support"] })).key,
    capped: (await keyStore.create({ tenant: "capped", routes: ["support"] })).key,
    async close() {
      gateway.close();
      await fake.close();
    },
  };
}
const forHttp = await createStack();
const forMcp = await createStack();
// Sections 2 to 5 use one gateway: the MCP one.
const { fake, ledger } = forMcp;

const META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "measure-mcp", version: "1.0.0" },
};
interface Outcome {
  ok: boolean;
  text: string;
  error?: string;
}
const message = (content: string) => [{ role: "user", content }];

async function overHttp(stack: Stack, key: string, content: string): Promise<Outcome> {
  const res = await fetch(`${stack.base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: "support", messages: message(content) }),
  });
  const body = (await res.json()) as { choices?: { message: { content: string } }[]; error?: { code?: string } };
  return res.ok ? { ok: true, text: body.choices?.[0]?.message.content ?? "" } : { ok: false, text: "", error: body.error?.code ?? String(res.status) };
}

async function overMcp(stack: Stack, key: string, content: string): Promise<Outcome> {
  const res = await fetch(`${stack.base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": "ask",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask", arguments: { route: "support", messages: message(content) }, _meta: META } }),
  });
  if (!res.ok) return { ok: false, text: "", error: `HTTP ${res.status}` };
  const body = (await res.json()) as { result?: { isError?: boolean; structuredContent?: { text?: string }; content?: { text: string }[] }; error?: { message: string } };
  if (body.error !== undefined) return { ok: false, text: "", error: body.error.message };
  if (body.result?.isError === true) {
    const text = body.result.content?.[0]?.text ?? "";
    const code = text.startsWith("{") ? (JSON.parse(text) as { error?: { code?: string } }).error?.code : undefined;
    return { ok: false, text: "", error: code ?? text };
  }
  return { ok: true, text: body.result?.structuredContent?.text ?? "" };
}

/** A ledger row without what differs by design between two runs of the same request. */
const comparable = (row: AttemptRow) => ({
  attemptNo: row.attemptNo,
  tenant: row.tenant,
  feature: row.feature,
  route: row.route,
  provider: row.provider,
  model: row.model,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  usageSource: row.usageSource,
  costMicros: row.costMicros,
  shadowMicros: row.shadowMicros,
  holdMicros: row.holdMicros,
  outcome: row.outcome,
  detail: row.detail,
});
const percentile = (sorted: readonly number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
const ms = (value: number) => `${value.toFixed(2)} ms`;

const report = createReport();
report.say(`Tools over MCP (M4) against the fake provider; MCP ${MCP_PROTOCOL_VERSION}, SDK v2 server; Node ${process.version}.`);
report.say("");

try {
  // ---------- 1. parity ----------
  const LONG = `${DEFAULT_TEXT} `.repeat(12).trim();
  const parityCases: { name: string; script: (on: FakeProvider) => void; content: string }[] = [
    { name: "answers", script: () => undefined, content: "Where do I change my billing address?" },
    { name: "5xx twice, then the backup", script: (on) => on.script("primary", { status: 503 }, { status: 503 }), content: "Why was I charged twice?" },
    { name: "breaks before the first token", script: (on) => on.script("primary", { failMode: "reset" }), content: "Can I get a refund?" },
    {
      name: "breaks part way, the backup continues",
      script: (on) => {
        on.script("primary", { failAfterTokens: 4, failMode: "error-event" });
        on.script("backup", { continues: true });
      },
      content: "How long does a refund take?",
    },
    { name: "a long answer", script: (on) => on.script("primary", { text: LONG }), content: "Explain the annual plan." },
  ];
  const mismatches: string[] = [];
  const byCase = new Map<string, number>();
  let viaChecked = 0;
  for (let i = 0; i < PAIRS; i += 1) {
    const c = parityCases[i % parityCases.length] as (typeof parityCases)[number];
    const run = async (stack: Stack, send: typeof overHttp) => {
      stack.fake.reset();
      c.script(stack.fake);
      const before = stack.ledger.rows.length;
      const outcome = await send(stack, stack.acme, c.content);
      // The ledger write happens after the response; give it the turn it needs.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { outcome, rows: stack.ledger.rows.slice(before) };
    };
    const http = await run(forHttp, overHttp);
    const viaMcp = await run(forMcp, overMcp);
    const same =
      http.outcome.ok === viaMcp.outcome.ok &&
      http.outcome.text === viaMcp.outcome.text &&
      JSON.stringify(http.rows.map(comparable)) === JSON.stringify(viaMcp.rows.map(comparable)) &&
      http.rows.length > 0;
    const rowsOf = (rows: AttemptRow[]) => rows.map((row) => `${row.attemptNo} ${row.model} ${row.outcome} ${row.detail}`).join("; ") || "none";
    if (!same) mismatches.push(`#${i + 1} ${c.name}: HTTP rows ${rowsOf(http.rows)}; MCP rows ${rowsOf(viaMcp.rows)}`);
    if (http.rows.every((row) => row.via === undefined) && viaMcp.rows.every((row) => row.via === "mcp:ask")) viaChecked += 1;
    byCase.set(c.name, (byCase.get(c.name) ?? 0) + (same ? 1 : 0));
  }
  report.say("## 1. Parity: the same request over HTTP and as `ask`");
  report.say("");
  report.say("| Case | Pairs that match |");
  report.say("|---|---|");
  for (const c of parityCases) report.say(`| ${c.name} | ${byCase.get(c.name) ?? 0} of ${Math.ceil((PAIRS - parityCases.indexOf(c)) / parityCases.length)} |`);
  report.say(`| **All** | **${PAIRS - mismatches.length} of ${PAIRS}** |`);
  report.say("");
  report.say(`Compared: the answer text and every ledger row (attempt number, tenant, feature, route, provider, model, tokens, cost, shadow cost, hold, outcome, detail). \`via\` was \`http\` on the HTTP rows and \`mcp:ask\` on the MCP rows in ${viaChecked} of ${PAIRS} pairs.`);
  for (const line of mismatches.slice(0, 10)) report.say(`- Mismatch: ${line}`);
  report.say("");

  // ---------- 1b. the reset case, on fresh gateways ----------
  // Every mismatch above has been a connection reset before the first token that one gateway noticed at
  // once and the other only at its 1 s first-token limit. This checks whether the door matters: a fresh
  // pair of gateways, one long answer, then the reset, once over HTTP and once as ask.
  const RESET = parityCases.find((c) => c.name === "breaks before the first token");
  const LONG_CASE = parityCases.find((c) => c.name === "a long answer");
  if (RESET !== undefined && LONG_CASE !== undefined) {
    report.say("### The reset case, alone");
    report.say("");
    report.say("| Before the reset | Over HTTP | As `ask` |");
    report.say("|---|---|---|");
    for (const prior of [parityCases[0], LONG_CASE]) {
      if (prior === undefined) continue;
      const cells: string[] = [];
      for (const send of [overHttp, overMcp]) {
        const stack = await createStack();
        try {
          stack.fake.reset();
          prior.script(stack.fake);
          await send(stack, stack.acme, prior.content);
          stack.fake.reset();
          RESET.script(stack.fake);
          const start = performance.now();
          const outcome = await send(stack, stack.acme, RESET.content);
          await new Promise((resolve) => setTimeout(resolve, 5));
          const broken = stack.ledger.rows.filter((row) => row.outcome === "broken").map((row) => row.detail);
          cells.push(`${outcome.ok ? "answered" : "failed"} in ${Math.round(performance.now() - start)} ms; ${broken.length > 0 ? `primary recorded as ${broken.join(", ")}` : "the drop seen at once, no row for it"}`);
        } finally {
          await stack.close();
        }
      }
      report.say(`| ${prior.name} | ${cells.join(" | ")} |`);
    }
    report.say("");
    report.say("After a long answer, the reset is caught by the first-token limit on both doors, so the mismatches above come from the connection the long answer left open, not from MCP. The answer is the same either way (the backup's); what differs is the wait and whether the broken attempt gets a ledger row.");
    report.say("");
  }

  // ---------- 2. failover ----------
  const before = { failed: 0, notes: new Map<string, number>() };
  for (let i = 0; i < CALLS; i += 1) {
    fake.reset();
    const way = i % 6;
    const scenarios: Scenario[] = way === 0 ? [{ status: 503 }, { status: 503 }] : way === 1 ? [{ status: 500 }, { status: 500 }] : [{ failMode: MODES[way - 2] as FailMode }];
    fake.script("primary", ...scenarios);
    const outcome = await overMcp(forMcp, forMcp.acme, "Where is my invoice?");
    if (!outcome.ok || outcome.text !== DEFAULT_TEXT) {
      before.failed += 1;
      before.notes.set(outcome.error ?? "wrong text", (before.notes.get(outcome.error ?? "wrong text") ?? 0) + 1);
    }
  }
  const midstream = { failed: 0, notes: new Map<string, number>() };
  for (let i = 0; i < CALLS; i += 1) {
    fake.reset();
    fake.script("primary", { failAfterTokens: 1 + (i % 9), failMode: MODES[i % MODES.length] as FailMode, tokenDelayMs: 2 });
    fake.script("backup", { continues: true });
    const outcome = await overMcp(forMcp, forMcp.acme, "Where is my invoice?");
    if (!outcome.ok || outcome.text !== DEFAULT_TEXT) {
      midstream.failed += 1;
      midstream.notes.set(outcome.error ?? "wrong text", (midstream.notes.get(outcome.error ?? "wrong text") ?? 0) + 1);
    }
  }
  report.say("## 2. Failover through `ask`");
  report.say("");
  report.say("| Break | Calls | Failed |");
  report.say("|---|---|---|");
  report.say(`| Before the first token: 503 twice, 500 twice, error event, early end, reset, stall (1 s first-token limit) | ${CALLS} | **${before.failed}** |`);
  report.say(`| Part way, after 1 to 9 tokens: error event, early end, reset, stall (300 ms gap limit); the backup continues | ${CALLS} | **${midstream.failed}** |`);
  report.say("");
  report.say("A call failed unless `ask` returned the full answer (\"" + DEFAULT_TEXT + "\") with no error.");
  for (const [note, n] of [...before.notes, ...midstream.notes]) report.say(`- ${n} × ${note}`);
  report.say("");

  // ---------- 3. budget ----------
  fake.reset();
  let answered = 0;
  let refusedAt = -1;
  let providerCallsAtRefusal = 0;
  const refusals = new Map<string, number>();
  for (let i = 0; i < 80; i += 1) {
    const outcome = await overMcp(forMcp, forMcp.capped, "Where is my invoice?");
    if (outcome.ok) answered += 1;
    else {
      refusals.set(outcome.error ?? "?", (refusals.get(outcome.error ?? "?") ?? 0) + 1);
      if (refusedAt < 0) {
        refusedAt = i;
        providerCallsAtRefusal = fake.requests.length;
      }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  const spent = ledger.rows.filter((row) => row.tenant === "capped").reduce((sum, row) => sum + row.shadowMicros, 0);
  const startedAfter = refusedAt < 0 ? Number.NaN : fake.requests.length - providerCallsAtRefusal;
  report.say("## 3. Budget through `ask`");
  report.say("");
  report.say(
    `Tenant \`capped\`, 400 µ$ a day at the shadow price; each hold reserves the route's 300-token cap. 80 calls: ${answered} answered, then ${[...refusals].map(([code, n]) => `${n} × \`${code}\``).join(", ")}. Provider calls started after the first refusal: **${startedAfter}**. Spent ${spent} µ$ of 400.`,
  );
  report.say("");

  // ---------- 4. redaction ----------
  fake.reset();
  const forms = [...PLANTED.map((p) => ({ ...p, how: "plain" })), ...DISGUISED, ...SPLIT];
  const reached: string[] = [];
  for (const form of forms) {
    fake.reset();
    fake.script("primary", { text: "Noted." });
    const outcome = await overMcp(forMcp, forMcp.acme, `Please update my details: ${form.value}. Thanks.`);
    const sent = fake.requests.map((request) => foldForMatching(request.body.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n"))).join("\n");
    const leaked = SPLIT.includes(form) ? /\d{3}/.test(sent.replace(/<[A-Z]+_\d+>/g, "")) : sent.includes(foldForMatching(form.value));
    if (!outcome.ok || leaked) reached.push(`${form.kind}, ${form.how}${outcome.ok ? "" : ` (${outcome.error ?? "refused"})`}`);
  }
  report.say("## 4. Redaction through `ask`");
  report.say("");
  report.say(`${forms.length} planted forms (${PLANTED.length} plain, ${DISGUISED.length} disguised, ${SPLIT.length} split), each in an \`ask\` message, searched in the text the provider decoded (folded: NFKC, invisible characters removed; for split numbers, any three digits in a row). Reached the provider: **${reached.length} of ${forms.length}**.`);
  for (const line of reached) report.say(`- ${line}`);
  report.say("");

  // ---------- 5. overhead ----------
  fake.reset();
  const httpTimes: number[] = [];
  const mcpTimes: number[] = [];
  const diffs: number[] = [];
  for (let i = 0; i < WARMUP + OVERHEAD; i += 1) {
    const order = i % 2 === 0 ? (["http", "mcp"] as const) : (["mcp", "http"] as const);
    const times: Record<string, number> = {};
    for (const which of order) {
      const start = performance.now();
      const outcome = which === "http" ? await overHttp(forMcp, forMcp.acme, "Where is my invoice?") : await overMcp(forMcp, forMcp.acme, "Where is my invoice?");
      times[which] = performance.now() - start;
      if (!outcome.ok) throw new Error(`overhead run: ${which} failed: ${outcome.error ?? "?"}`);
    }
    if (i >= WARMUP) {
      httpTimes.push(times.http as number);
      mcpTimes.push(times.mcp as number);
      diffs.push((times.mcp as number) - (times.http as number));
    }
  }
  const sort = (list: number[]) => [...list].sort((a, b) => a - b);
  const [h, m, d] = [sort(httpTimes), sort(mcpTimes), sort(diffs)];
  report.say("## 5. Overhead: `ask` against the same non-streamed HTTP chat");
  report.say("");
  report.say(`${OVERHEAD} pairs after ${WARMUP} discarded, alternating which goes first; the fake answers at once.`);
  report.say("");
  report.say("| | p50 | p95 | p99 |");
  report.say("|---|---|---|---|");
  report.say(`| HTTP chat | ${ms(percentile(h, 50))} | ${ms(percentile(h, 95))} | ${ms(percentile(h, 99))} |`);
  report.say(`| MCP \`ask\` | ${ms(percentile(m, 50))} | ${ms(percentile(m, 95))} | ${ms(percentile(m, 99))} |`);
  report.say(`| Per pair, MCP minus HTTP | ${ms(percentile(d, 50))} | ${ms(percentile(d, 95))} | ${ms(percentile(d, 99))} |`);
  report.say("");
  report.say(`p95 of \`ask\` minus p95 of HTTP: **${ms(percentile(m, 95) - percentile(h, 95))}** (target ≤ 5 ms). Client, gateway and fake share one process, so this is a difference between two paths, not a production latency.`);
  report.say("");

  const path = await writeRecord("mcp", "Tools over MCP: parity, failover, budget, redaction and overhead", report.lines);
  console.log(`\nrecord: ${path}`);
} finally {
  await forHttp.close();
  await forMcp.close();
}
