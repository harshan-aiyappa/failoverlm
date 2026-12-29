/**
 * Routing by difficulty (v1.1, ADR 0010, slice D1): the heuristic scorer, the
 * tier choice, the config's refusals, and a tiered route end to end through
 * the gateway with the fake provider: headers, ledger rows, the span and the
 * counter, overrides and key scope, a prompt run, and a target's reasoning
 * setting reaching the provider.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { metrics, trace } from "@opentelemetry/api";
import { MetricReader, MeterProvider } from "@opentelemetry/sdk-metrics";
import type { DataPoint } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createGatewayServer, TIER_HEADER, TIER_ROUTE_HEADER } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import type { CheckResult, ModelOutput } from "../src/checks/types.ts";
import { ConfigError, parseConfig, resolveRoute } from "../src/config.ts";
import type { MoneyConfig, ResolvedDifficulty } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { chooseTier } from "../src/routing/difficulty/choose.ts";
import { heuristicScore, heuristicSignals } from "../src/routing/difficulty/heuristic.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { resetMeters } from "../src/telemetry.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryLedger } from "../src/testing/memory-money.ts";

const ENV = { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
const EASY = "How do I reset my password?";
/** A GSM8K-style problem in the helpdesk's words: several quantities, a condition, a percentage. */
const HARD =
  "Delivery is free for orders of ₹999 or more after discounts; otherwise it costs ₹60. A cart comes to ₹1,150 and has a 15% coupon. " +
  "What does the customer pay in total, including delivery?";
const TRIAGE = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice; wants the duplicate back." };

describe("the heuristic scorer", () => {
  it("scores a short question low and a multi-step calculation high, inside 0..1", () => {
    const easy = heuristicScore(EASY);
    const hard = heuristicScore(HARD);
    assert.equal(easy.score, 0);
    assert.ok(hard.score >= 0.5, `hard scored ${hard.score}`);
    for (const text of ["", " ", "1 2 3 4 5 6 7 8 9 ".repeat(200), "each per total if % ".repeat(50)]) {
      const { score } = heuristicScore(text);
      assert.ok(score >= 0 && score <= 1, `${score} out of range`);
    }
  });

  it("counts its signals: numbers as written, step words as whole words, code and asks for reasoning", () => {
    assert.deepEqual(heuristicSignals(HARD), { words: 34, numbers: 4, stepWords: 4, asksForReasoning: false, hasCode: false });
    // "percentage" isn't "percent", and "leftover" isn't "left": whole words only.
    assert.equal(heuristicSignals("the percentage of leftover items").stepWords, 0);
    assert.equal(heuristicSignals("Explain why this fails, step by step.").asksForReasoning, true);
    assert.equal(heuristicSignals("```ts\nconst a = 1;\n```").hasCode, true);
    assert.equal(heuristicSignals("function add(a, b) { return a + b; }").hasCode, true);
  });

  it("is the same every time for the same text", () => {
    assert.deepEqual(heuristicScore(HARD), heuristicScore(HARD));
  });

  it("scores Hindi on length and numbers only: its words aren't on the English list", () => {
    const hindi = "मुझसे मार्च के लिए दो बार ₹1,330 और ₹1,520 लिया गया, कुल ₹2,850। कृपया ₹1,520 वापस करें।";
    const signals = heuristicSignals(hindi);
    assert.equal(signals.stepWords, 0);
    assert.equal(signals.numbers, 4);
  });
});

describe("choosing the tier", () => {
  const route = (name: string) => ({ name, deadlineMs: 1_000, maxOutputTokens: 10, personalData: "redact" as const, onRefusal: "stop" as const, targets: [] });
  const difficulty = (threshold: number): ResolvedDifficulty => ({ fast: route("f"), strong: route("s"), scorer: "heuristic", threshold, override: false });

  it("sends a score at the threshold to strong, and one below it to fast", () => {
    const { score } = heuristicScore(HARD);
    assert.equal(chooseTier(difficulty(score), HARD).tier, "strong");
    assert.equal(chooseTier(difficulty(score + 0.001), HARD).tier, "fast");
    const chosen = chooseTier(difficulty(0.5), EASY);
    assert.deepEqual([chosen.tier, chosen.route.name, chosen.scorer, chosen.difficulty], ["fast", "f", "heuristic", 0]);
    assert.ok(chosen.scorerMs >= 0 && chosen.scorerMs < 50);
  });

  it("takes a preset tier without scoring", () => {
    const chosen = chooseTier(difficulty(0.5), EASY, { tier: "strong", by: "override" });
    assert.deepEqual([chosen.tier, chosen.route.name, chosen.scorer, chosen.difficulty], ["strong", "s", "override", undefined]);
  });
});

describe("tiered routes in the config", () => {
  const providers = { local: { baseUrl: "http://127.0.0.1:11434/v1" }, cloud: { baseUrl: "https://openrouter.ai/api/v1" }, google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", dialect: "gemini" } };
  const tiers = { fast: "help-fast", strong: "help-strong" };
  const plain = (model: string, extra: Record<string, unknown> = {}) => ({ targets: [{ provider: "local", model }], ...extra });
  const problems = (routes: Record<string, unknown>): string[] => {
    try {
      parseConfig({ providers, routes }, {});
    } catch (error) {
      if (error instanceof ConfigError) return error.problems;
      throw error;
    }
    return [];
  };

  it("resolves a tiered route to its two tier routes, with the strong tier's deadline and cap", () => {
    const config = parseConfig(
      {
        providers,
        routes: {
          help: { difficulty: { tiers, threshold: 0.4, override: true } },
          "help-fast": plain("mistral", { maxOutputTokens: 512, deadlineMs: 30_000 }),
          "help-strong": { targets: [{ provider: "local", model: "qwen3:8b", reasoning: "none" }], maxOutputTokens: 2_048, deadlineMs: 300_000 },
        },
      },
      {},
    );
    const help = resolveRoute(config, "help");
    assert.deepEqual([help?.deadlineMs, help?.maxOutputTokens, help?.targets], [300_000, 2_048, []]);
    assert.deepEqual([help?.difficulty?.fast.name, help?.difficulty?.strong.name, help?.difficulty?.scorer, help?.difficulty?.threshold, help?.difficulty?.override], ["help-fast", "help-strong", "heuristic", 0.4, true]);
    assert.equal(help?.difficulty?.strong.targets[0]?.reasoning, "none");
    assert.equal(help?.difficulty?.fast.targets[0]?.reasoning, undefined);
    // Defaults: the heuristic, a threshold of 0.5, no overrides.
    const defaults = parseConfig({ providers, routes: { help: { difficulty: { tiers } }, "help-fast": plain("a"), "help-strong": plain("b") } }, {});
    assert.deepEqual(resolveRoute(defaults, "help")?.difficulty && { ...resolveRoute(defaults, "help")?.difficulty, fast: undefined, strong: undefined }, {
      fast: undefined,
      strong: undefined,
      scorer: "heuristic",
      threshold: 0.5,
      override: false,
    });
  });

  it("refuses a route with both targets and difficulty, or neither", () => {
    assert.deepEqual(problems({ help: { ...plain("a"), difficulty: { tiers } }, "help-fast": plain("a"), "help-strong": plain("b") }), ["routes.help: give it targets or difficulty, not both"]);
    assert.deepEqual(problems({ help: {} }), ["routes.help: give it targets (a chain of models) or difficulty (two tier routes)"]);
  });

  it("refuses a missing tier, a tiered tier, and the same route twice", () => {
    assert.deepEqual(problems({ help: { difficulty: { tiers } }, "help-fast": plain("a") }), ['routes.help: its strong tier is "help-strong", which is not in routes']);
    assert.deepEqual(problems({ help: { difficulty: { tiers } }, "help-fast": plain("a"), "help-strong": { difficulty: { tiers: { fast: "help-fast", strong: "x" } } }, x: plain("b") }), [
      'routes.help: its strong tier "help-strong" is itself tiered; a tier must be a route with targets (one level of tiers)',
    ]);
    assert.deepEqual(problems({ help: { difficulty: { tiers: { fast: "help", strong: "help-strong" } } }, "help-strong": plain("b") }), [
      'routes.help: its fast tier "help" is itself tiered; a tier must be a route with targets (one level of tiers)',
    ]);
    assert.deepEqual(problems({ help: { difficulty: { tiers: { fast: "one", strong: "one" } } }, one: plain("a") }), ['routes.help: fast and strong are both "one"; a tiered route needs two different routes']);
  });

  it("refuses tiers that disagree on personal data, and settings a tiered route takes from its tiers", () => {
    assert.deepEqual(problems({ help: { difficulty: { tiers } }, "help-fast": plain("a", { personalData: "send" }), "help-strong": plain("b") }), [
      "routes.help: its tiers handle personal data differently (help-fast: send, help-strong: redact); make them agree",
    ]);
    assert.deepEqual(problems({ help: { difficulty: { tiers }, deadlineMs: 5_000, personalData: "send" }, "help-fast": plain("a"), "help-strong": plain("b") }), [
      "routes.help: a tiered route takes deadlineMs, personalData from its tier routes; set them there",
    ]);
  });

  it("refuses a localOnly tiered route with a tier that isn't localOnly", () => {
    assert.deepEqual(problems({ help: { difficulty: { tiers }, localOnly: true }, "help-fast": plain("a", { localOnly: true }), "help-strong": plain("b") }), [
      'routes.help: localOnly, but its tier "help-strong" is not localOnly',
    ]);
    assert.deepEqual(problems({ help: { difficulty: { tiers }, localOnly: true }, "help-fast": plain("a", { localOnly: true }), "help-strong": plain("b", { localOnly: true }) }), []);
  });

  it("refuses reasoning on a gemini target, and a reasoning level it doesn't know", () => {
    assert.deepEqual(problems({ g: { targets: [{ provider: "google", model: "gemini-flash-lite-latest", reasoning: "none" }] } }), [
      'routes.g: google/gemini-flash-lite-latest speaks the gemini dialect, where reasoning isn\'t supported yet; leave it out',
    ]);
    assert.equal(problems({ r: { targets: [{ provider: "local", model: "a", reasoning: "max" }] } }).length, 1);
  });
});

/** Reads metrics on demand. */
class TestReader extends MetricReader {
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

describe("a tiered route through the gateway", () => {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  let reader: TestReader;
  let fake: FakeProvider;
  let gateway: Server;
  let base: string;
  let ledger: MemoryLedger;
  const log = memoryLogger();
  const keyStore = createMemoryKeyStore();
  const keys: Record<string, string> = {};
  /** What the next output checks return, in order. */
  let verdicts: CheckResult[] = [];

  before(async () => {
    trace.setGlobalTracerProvider(tracerProvider);
    fake = await startFakeProvider();
    const registry = await loadPrompts(fileURLToPath(new URL("../prompts/", import.meta.url)));
    const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
    const config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 } },
        routes: {
          help: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" } } },
          picky: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" }, override: true } },
          "help-fast": { maxOutputTokens: 150, targets: [{ provider: "fake", model: "small" }, { provider: "fake", model: "small-backup" }] },
          "help-strong": { maxOutputTokens: 600, deadlineMs: 120_000, targets: [{ provider: "fake", model: "thinker", reasoning: "none" }] },
          plain: { targets: [{ provider: "fake", model: "small" }] },
        },
        prices: { "fake/small": free, "fake/small-backup": free, "fake/thinker": free },
        money: { shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: { acme: { dailyMicros: 1_000_000 } } },
        auth: { cacheMs: 0 },
        prompts: { "ticket-triage": { version: 1 } },
      },
      ENV,
    );
    ledger = createMemoryLedger();
    const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money: createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log }) });
    const check = (output: ModelOutput): CheckResult => verdicts.shift() ?? { status: "ok", value: JSON.parse(output.text) as unknown, cheapFix: false };
    gateway = createGatewayServer({
      config,
      log,
      chat,
      prompts: { registry, run: createPromptRunner({ chat, check }) },
      auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() },
    });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    keys.help = (await keyStore.create({ tenant: "acme", routes: ["help", "plain"] })).key;
    keys.picky = (await keyStore.create({ tenant: "acme", routes: ["picky", "plain"] })).key;
    keys.chooser = (await keyStore.create({ tenant: "acme", routes: ["picky", "help", "plain"], mayChooseTier: true })).key;
  });
  beforeEach(() => {
    reader = new TestReader();
    metrics.disable();
    metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
    resetMeters();
    exporter.reset();
    ledger.rows.length = 0;
    verdicts = [];
  });
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  const ask = (route: string, content: string, key: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
      body: JSON.stringify({ model: route, messages: [{ role: "user", content }] }),
    });
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const decisions = async () => {
    const { resourceMetrics } = await reader.collect();
    const metric = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics).find((m) => m.descriptor.name === "failoverlm.route_decisions");
    return ((metric?.dataPoints ?? []) as DataPoint<number>[]).map((point) => ({ ...point.attributes, value: point.value }));
  };

  it("sends an easy request to the fast tier and says so in headers, the ledger, the log, the span and the counter", async () => {
    const res = await ask("help", EASY, keys.help as string);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]?.message.content, DEFAULT_TEXT);
    assert.deepEqual([res.headers.get(TIER_HEADER), res.headers.get(TIER_ROUTE_HEADER)], ["fast", "help-fast"]);
    assert.deepEqual(fake.requests.map((request) => request.model), ["small"]);
    // The tier route's cap, not the strong tier's.
    assert.equal(fake.requests[0]?.body.max_tokens, 150);
    const [row] = ledger.rows;
    assert.deepEqual([row?.route, row?.model, row?.tier], ["help-fast", "small", { tieredRoute: "help", tier: "fast", scorer: "heuristic", difficulty: 0 }]);
    const chatLine = lines("chat").at(-1);
    assert.deepEqual([chatLine?.route, chatLine?.tieredRoute, chatLine?.tier, chatLine?.scorer, chatLine?.difficulty], ["help-fast", "help", "fast", "heuristic", 0]);
    assert.equal(lines("request").at(-1)?.route, "help");
    const root = exporter.getFinishedSpans().find((span) => span.name === "POST /v1/chat/completions");
    assert.deepEqual(
      [root?.attributes["failoverlm.route"], root?.attributes["failoverlm.tier"], root?.attributes["failoverlm.tier_route"], root?.attributes["failoverlm.scorer"], root?.attributes["failoverlm.difficulty"]],
      ["help", "fast", "help-fast", "heuristic", 0],
    );
    assert.equal(typeof root?.attributes["failoverlm.scorer_ms"], "number");
    assert.deepEqual(await decisions(), [{ route: "help", tier: "fast", scorer: "heuristic", value: 1 }]);
  });

  it("sends a hard request to the strong tier, whose target's reasoning setting goes upstream", async () => {
    const res = await ask("help", HARD, keys.help as string);
    assert.equal(res.status, 200);
    assert.deepEqual([res.headers.get(TIER_HEADER), res.headers.get(TIER_ROUTE_HEADER)], ["strong", "help-strong"]);
    const [request] = fake.requests;
    assert.equal(request?.model, "thinker");
    assert.equal(request?.body.max_tokens, 600);
    assert.equal((request?.raw as Record<string, unknown>).reasoning_effort, "none");
    const row = ledger.rows[0];
    assert.deepEqual([row?.route, row?.tier?.tier, row?.tier?.tieredRoute], ["help-strong", "strong", "help"]);
    assert.ok((row?.tier?.difficulty ?? 0) >= 0.5);
  });

  it("sends no reasoning setting for a target that doesn't set one", async () => {
    await ask("plain", EASY, keys.help as string);
    assert.equal(Object.hasOwn(fake.requests[0]?.raw as object, "reasoning_effort"), false);
  });

  it("fails over inside the tier: every attempt's row carries the tier", async () => {
    fake.script("small", { status: 503 }, { status: 503 });
    const res = await ask("help", EASY, keys.help as string);
    assert.equal(res.status, 200);
    assert.deepEqual(fake.requests.map((request) => request.model), ["small", "small", "small-backup"]);
    assert.deepEqual(ledger.rows.map((row) => [row.model, row.tier?.tier]), [["small-backup", "fast"]]);
    assert.equal(res.headers.get(TIER_HEADER), "fast");
  });

  it("reaches a tier only through the tiered name: a key for help can't name help-strong", async () => {
    const res = await ask("help-strong", EASY, keys.help as string);
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "route_not_allowed");
    assert.equal(fake.requests.length, 0);
  });

  it("lets a caller pick the tier only where the route allows it and the key was made with --choose-tier", async () => {
    const code = async (res: Response) => [res.status, ((await res.json()) as { error?: { code: string } }).error?.code];
    // The route doesn't allow overrides, even for a key that may choose.
    assert.deepEqual(await code(await ask("help", EASY, keys.chooser as string, { [TIER_HEADER]: "strong" })), [403, "tier_override_off"]);
    // The route allows them, but this key may not.
    assert.deepEqual(await code(await ask("picky", EASY, keys.picky as string, { [TIER_HEADER]: "strong" })), [403, "tier_not_allowed"]);
    // Not a tier; and a route without tiers.
    assert.deepEqual(await code(await ask("picky", EASY, keys.chooser as string, { [TIER_HEADER]: "medium" })), [400, "invalid_tier"]);
    assert.deepEqual(await code(await ask("plain", EASY, keys.chooser as string, { [TIER_HEADER]: "fast" })), [400, "route_not_tiered"]);
    assert.equal(fake.requests.length, 0);
    // Both allow it: the easy request goes strong, recorded as an override with no score.
    const res = await ask("picky", EASY, keys.chooser as string, { [TIER_HEADER]: "strong" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get(TIER_HEADER), "strong");
    assert.deepEqual(ledger.rows.map((row) => row.tier), [{ tieredRoute: "picky", tier: "strong", scorer: "override" }]);
    assert.deepEqual(await decisions(), [{ route: "picky", tier: "strong", scorer: "override", value: 1 }]);
  });

  it("runs a prompt on a tiered route: it scores the caller's text, not the template, and a repair keeps the tier", async () => {
    const run = (ticket: string) =>
      fetch(`${base}/v1/prompts/run`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${keys.help as string}` },
        body: JSON.stringify({ prompt: "ticket-triage", route: "help", variables: { ticket_text: ticket } }),
      });
    fake.script("small", { text: JSON.stringify(TRIAGE) });
    const easy = await run("I was charged twice for March.");
    assert.equal(easy.status, 200);
    assert.deepEqual([easy.headers.get(TIER_HEADER), easy.headers.get(TIER_ROUTE_HEADER)], ["fast", "help-fast"]);
    assert.equal(lines("prompt_run").at(-1)?.tier, "fast");
    // The score is the ticket's own ("twice" is a step word), not the rendered template's.
    assert.equal(ledger.rows[0]?.tier?.difficulty, heuristicScore("I was charged twice for March.").score);
    assert.notEqual(heuristicScore("I was charged twice for March.").score, heuristicScore(String(fake.requests[0]?.body.messages.at(-1)?.content)).score);
    assert.deepEqual(ledger.rows.map((row) => [row.model, row.promptId, row.tier?.tier, row.tier?.scorer]), [["small", "ticket-triage", "fast", "heuristic"]]);

    // The repair message is long and full of check errors; it isn't scored, it keeps the first answer's tier.
    ledger.rows.length = 0;
    fake.script("small", { text: JSON.stringify({ ...TRIAGE, wants_refund: "true" }) }, { text: JSON.stringify(TRIAGE) });
    verdicts = [{ status: "repair", errors: ['/wants_refund must be boolean, got the string "true"'] }];
    const repaired = await run("I was charged twice for March.");
    assert.equal(repaired.status, 200);
    assert.deepEqual(((await repaired.json()) as { checks: unknown }).checks, { cheap_fix: false, repaired: true });
    assert.deepEqual(ledger.rows.map((row) => [row.model, row.tier?.tier, row.tier?.scorer]), [
      ["small", "fast", "heuristic"],
      ["small", "fast", "repair"],
    ]);
  });
});
