/**
 * The Gemini dialect: the request it builds, the stream it reads, and the
 * whole gateway with Gemini targets in the chain, against the fake provider's
 * Gemini mode. A stream that breaks on one dialect continues on the other.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { ChatRequest } from "../src/api/chat-request.ts";
import { createGatewayServer } from "../src/api/server.ts";
import type { ChatHandler } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { ConfigError, parseConfig } from "../src/config.ts";
import type { MoneyConfig, ResolvedTarget } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { createMoney } from "../src/money/money.ts";
import { buildGeminiCall, createGeminiParser, readGeminiRateLimit } from "../src/providers/gemini.ts";
import { CONTINUE_INSTRUCTION } from "../src/routing/continuation.ts";
import { createHealth } from "../src/routing/health.ts";
import type { StreamEvent } from "../src/stream/sse-parser.ts";
import { BAD_USAGE, DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FailMode, FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryLedger } from "../src/testing/memory-money.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import type { SseEvent } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const TIMERS = { firstTokenTimeoutMs: 10_000, tokenGapTimeoutMs: 10_000 };
const gemini: ResolvedTarget = {
  providerName: "google",
  provider: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/", dialect: "gemini", apiKeyEnv: "GEMINI_API_KEY", ...TIMERS },
  model: "gemini-flash-latest",
  continuation: "instruction",
};
const request = (fields: Partial<ChatRequest> = {}): ChatRequest => ({
  model: "default",
  messages: [{ role: "user", content: "Hello" }],
  ...fields,
});

describe("gemini dialect: the request", () => {
  const build = (fields: Partial<ChatRequest> = {}, target = gemini) => {
    const call = buildGeminiCall(target, request(fields), { GEMINI_API_KEY: "test-key" });
    return { ...call, json: JSON.parse(call.body) as Record<string, unknown> };
  };

  it("streams from the model's own path, with the key in a header, never in the URL", () => {
    const call = build();
    assert.equal(call.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:streamGenerateContent?alt=sse");
    assert.equal(call.headers["x-goog-api-key"], "test-key");
    assert.equal(call.headers.authorization, undefined);
    assert.ok(!call.url.includes("test-key"));
  });

  it("accepts a model written as models/<id>, and escapes the id", () => {
    assert.ok(build({}, { ...gemini, model: "models/gemini-flash-latest" }).url.endsWith("/models/gemini-flash-latest:streamGenerateContent?alt=sse"));
    assert.ok(build({}, { ...gemini, model: "a/b?c" }).url.includes("/models/a%2Fb%3Fc:"));
  });

  it("refuses to build a call when the key isn't set", () => {
    assert.throws(() => buildGeminiCall(gemini, request(), {}), /needs GEMINI_API_KEY/);
  });

  it("sends system messages as systemInstruction and the rest as user and model turns", () => {
    const { json } = build({
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello." },
        { role: "system", content: "Answer in English." },
        { role: "user", content: "Tell me about foxes." },
      ],
    });
    assert.deepEqual(json.systemInstruction, { parts: [{ text: "Be brief.\n\nAnswer in English." }] });
    assert.deepEqual(json.contents, [
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello." }] },
      { role: "user", parts: [{ text: "Tell me about foxes." }] },
    ]);
  });

  it("merges turns in a row from the same side into one turn", () => {
    const { json } = build({ messages: [{ role: "user", content: "One." }, { role: "user", content: "Two." }] });
    assert.deepEqual(json.contents, [{ role: "user", parts: [{ text: "One." }, { text: "Two." }] }]);
  });

  it("sends a request of system messages only as one user turn", () => {
    const { json } = build({ messages: [{ role: "system", content: "Say hi." }] });
    assert.equal(json.systemInstruction, undefined);
    assert.deepEqual(json.contents, [{ role: "user", parts: [{ text: "Say hi." }] }]);
  });

  it("renames the sampling parameters into generationConfig, and sends none it wasn't given", () => {
    assert.deepEqual(build({ max_tokens: 64, temperature: 0.2, top_p: 0.9, stop: "END", seed: 7 }).json.generationConfig, {
      maxOutputTokens: 64,
      temperature: 0.2,
      topP: 0.9,
      stopSequences: ["END"],
      seed: 7,
    });
    assert.deepEqual(build({ stop: ["A", "B"] }).json.generationConfig, { stopSequences: ["A", "B"] });
    assert.equal(build().json.generationConfig, undefined);
  });
});

const sse = (fields: Record<string, unknown>) => `data: ${JSON.stringify(fields)}\n\n`;
const text = (value: string, extra: Record<string, unknown> = {}) =>
  sse({ candidates: [{ content: { parts: [{ text: value }], role: "model" }, index: 0, ...extra }] });
const done = (reason: string, usage?: Record<string, unknown>) =>
  sse({ candidates: [{ content: { parts: [{ text: "" }], role: "model" }, finishReason: reason, index: 0 }], ...(usage ? { usageMetadata: usage } : {}) });
const USAGE = { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 };

function run(body: string, cuts: number[] = []): { events: StreamEvent[]; endedCleanly: boolean } {
  const bytes = new TextEncoder().encode(body);
  const parser = createGeminiParser();
  const events: StreamEvent[] = [];
  let from = 0;
  for (const at of [...cuts, bytes.length]) {
    events.push(...parser.push(bytes.slice(from, at)));
    from = at;
  }
  return { events, ...parser.end() };
}

describe("gemini dialect: reading the stream", () => {
  const STREAM = text("The quick") + text(" brown fox.") + done("STOP", USAGE);
  const EVENTS: StreamEvent[] = [
    { type: "delta", text: "The quick" },
    { type: "delta", text: " brown fox." },
    { type: "finish", reason: "stop" },
    { type: "usage", inputTokens: 12, outputTokens: 5 },
  ];

  it("reads text, the finish and usage, and ends cleanly without any [DONE]", () => {
    assert.deepEqual(run(STREAM), { events: EVENTS, endedCleanly: true });
  });

  it("gives the same events however the bytes are cut, a multi-byte character included", () => {
    const body = text("Café ") + text("ಕನ್ನಡ") + done("STOP", USAGE);
    const whole = run(body);
    const length = new TextEncoder().encode(body).length;
    for (let at = 1; at < length; at++) assert.deepEqual(run(body, [at]), whole, `cut at byte ${at}`);
    assert.deepEqual(run(body.replaceAll("\n", "\r\n")), whole, "CRLF line ends");
  });

  it("reads text and the finish reason from the same event", () => {
    assert.deepEqual(run(text("Done.", { finishReason: "STOP" })).events, [
      { type: "delta", text: "Done." },
      { type: "finish", reason: "stop" },
    ]);
  });

  it("joins the text parts of one event, and never passes on the model's thinking: a thought is a textless sign of life", () => {
    const body = sse({
      candidates: [{ content: { parts: [{ text: "Let me think.", thought: true }, { text: "Fo" }, { text: "xes." }], role: "model" } }],
    });
    assert.deepEqual(run(body).events, [{ type: "thinking" }, { type: "delta", text: "Foxes." }]);
    const thoughtOnly = sse({ candidates: [{ content: { parts: [{ text: "Still thinking.", thought: true }], role: "model" } }] });
    assert.deepEqual(run(thoughtOnly).events, [{ type: "thinking" }]);
  });

  it("bills thinking as output: candidates + thoughts, and tool-use prompt tokens as input; thoughts are also reasoning tokens", () => {
    const body = text("Hi.") + done("STOP", { promptTokenCount: 10, toolUsePromptTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 40 });
    assert.deepEqual(run(body).events.at(-1), { type: "usage", inputTokens: 13, outputTokens: 42, reasoningTokens: 40 });
  });

  it("takes the count from the finish: a running count on earlier events is never reported early", () => {
    const body = text("Hi", { index: 0 }).replace("}\n", `,"usageMetadata":{"promptTokenCount":12}}\n`) + text(" there.") + done("STOP", USAGE);
    const { events } = run(body);
    assert.deepEqual(events.filter((event) => event.type === "usage"), [{ type: "usage", inputTokens: 12, outputTokens: 5 }]);
    assert.equal(events.at(-2)?.type, "finish");
  });

  it("reports nothing for a stream that breaks, so the gateway's labelled estimate is used", () => {
    const body = sse({ candidates: [{ content: { parts: [{ text: "Hi" }] } }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 1 } });
    const { events, endedCleanly } = run(body);
    assert.deepEqual(events, [{ type: "delta", text: "Hi" }]);
    assert.equal(endedCleanly, false);
  });

  it("uses a count sent after the finish", () => {
    const body = text("Hi.") + done("STOP") + sse({ usageMetadata: USAGE });
    assert.deepEqual(run(body).events.slice(-2), [
      { type: "finish", reason: "stop" },
      { type: "usage", inputTokens: 12, outputTokens: 5 },
    ]);
  });

  for (const [reason, mapped] of [
    ["MAX_TOKENS", "length"],
    ["CONTINUATION", "length"],
    ["SAFETY", "content_filter"],
    ["RECITATION", "content_filter"],
    ["PROHIBITED_CONTENT", "content_filter"],
    ["SPII", "content_filter"],
  ] as const) {
    it(`maps ${reason} to "${mapped}", a clean end`, () => {
      const { events, endedCleanly } = run(text("Part") + done(reason));
      assert.deepEqual(events.at(-1), { type: "finish", reason: mapped });
      assert.equal(endedCleanly, true);
    });
  }

  for (const reason of ["OTHER", "MALFORMED_RESPONSE", "MISSING_THOUGHT_SIGNATURE", "SOMETHING_NEW"]) {
    it(`treats ${reason} as a broken answer, not a finish`, () => {
      const { events, endedCleanly } = run(text("Part") + done(reason));
      assert.deepEqual(events.at(-1), { type: "error", message: `the answer ended with ${reason}` });
      assert.equal(endedCleanly, false);
    });
  }

  it("ignores an unspecified or empty finish reason", () => {
    const { events, endedCleanly } = run(text("Hi", { finishReason: "FINISH_REASON_UNSPECIFIED" }) + text(" there", { finishReason: "" }));
    assert.deepEqual(events, [
      { type: "delta", text: "Hi" },
      { type: "delta", text: " there" },
    ]);
    assert.equal(endedCleanly, false);
  });

  it("reads a refused prompt (no candidates, a block reason) as a content-filtered empty answer", () => {
    const { events, endedCleanly } = run(sse({ promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 8 } }));
    assert.deepEqual(events, [
      { type: "finish", reason: "content_filter" },
      { type: "usage", inputTokens: 8, outputTokens: 0 },
    ]);
    assert.equal(endedCleanly, true);
  });

  it("reads an error event as an error, and nothing after it counts", () => {
    const body = text("Hi") + sse({ error: { code: 500, message: "Internal error", status: "INTERNAL" } }) + done("STOP", USAGE);
    const { events, endedCleanly } = run(body);
    assert.deepEqual(events, [
      { type: "delta", text: "Hi" },
      { type: "error", message: "Internal error" },
    ]);
    assert.equal(endedCleanly, false);
    assert.deepEqual(run(sse({ error: { status: "UNAVAILABLE" } })).events, [{ type: "error", message: "UNAVAILABLE" }]);
  });

  it("reads data that isn't JSON as an error, and skips comments", () => {
    assert.deepEqual(run(": keep-alive\n\n" + "data: {oops\n\n").events, [{ type: "error", message: "event data is not JSON" }]);
  });

  it("drops an event cut off at the end, and ignores counts that aren't whole numbers", () => {
    assert.deepEqual(run(text("Hi") + `data: {"candidates":[{"content":{"parts":[{"text":" there"}]}}]}`).events, [{ type: "delta", text: "Hi" }]);
    assert.deepEqual(run(done("STOP", { promptTokenCount: -1, candidatesTokenCount: 1.5 })).events, [{ type: "finish", reason: "stop" }]);
  });

  it("drops usage it can't trust: no prompt count, or any count sent that isn't whole and 0 or more", () => {
    const untrusted: Record<string, unknown>[] = [
      { candidatesTokenCount: 5, totalTokenCount: 17 }, // no prompt count: reading it as 0 would under-bill
      { totalTokenCount: 17 },
      { promptTokenCount: null, candidatesTokenCount: 5 },
      { promptTokenCount: "12", candidatesTokenCount: 5 },
      { promptTokenCount: 12, candidatesTokenCount: -1 },
      { promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 2.5 },
      { promptTokenCount: 12, candidatesTokenCount: 5, toolUsePromptTokenCount: "3" },
      { promptTokenCount: 2 ** 53, candidatesTokenCount: 5 },
    ];
    for (const usage of untrusted) {
      const { events, endedCleanly } = run(text("Hi.") + done("STOP", usage));
      assert.deepEqual(events, [{ type: "delta", text: "Hi." }, { type: "finish", reason: "stop" }], JSON.stringify(usage));
      assert.equal(endedCleanly, true, JSON.stringify(usage));
    }
  });

  it("reports JSON that isn't an object (null, a number, an array) as an error instead of throwing", () => {
    for (const data of ["null", "5", "[1]"]) {
      assert.deepEqual(run(text("Hi") + `data: ${data}\n\n` + done("STOP", USAGE)).events, [
        { type: "delta", text: "Hi" },
        { type: "error", message: "event data is not a JSON object" },
      ], data);
    }
  });
});

describe("gemini dialect: config", () => {
  const ENV = { GEMINI_API_KEY: "test-key" };
  const config = (continuation: string, dialect?: string) => ({
    providers: { google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKeyEnv: "GEMINI_API_KEY", ...(dialect ? { dialect } : {}) } },
    routes: { default: { targets: [{ provider: "google", model: "gemini-flash-latest", continuation }] } },
  });

  it("refuses prefill on a gemini target at startup: the reference doesn't say a model turn is continued", () => {
    assert.throws(() => parseConfig(config("prefill", "gemini"), ENV), (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /google\/gemini-flash-latest speaks the gemini dialect, where prefill isn't documented/);
      return true;
    });
    assert.equal(parseConfig(config("instruction", "gemini"), ENV).providers.google?.dialect, "gemini");
  });

  it("defaults to the openai dialect and refuses one it doesn't know", () => {
    assert.equal(parseConfig(config("prefill"), ENV).providers.google?.dialect, "openai");
    assert.throws(() => parseConfig(config("instruction", "cohere"), ENV), ConfigError);
  });
});

describe("gemini dialect: through the gateway, against the fake", () => {
  const QUESTION = [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Tell me about foxes." },
  ];
  const REST = " brown fox jumps over the lazy dog.";
  const ENV = { GEMINI_API_KEY: "test-key", FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
  const dies = (failMode: FailMode, at = 3) => ({ failAfterTokens: at, failMode, tokenDelayMs: 10 });

  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  let chat: ChatHandler;
  let ledger: MemoryLedger;
  let money: MoneyConfig;
  const log = memoryLogger();

  before(async () => {
    fake = await startFakeProvider();
    const config = parseConfig(
      {
        providers: {
          open: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 },
          google: { baseUrl: fake.geminiBaseUrl, dialect: "gemini", apiKeyEnv: "GEMINI_API_KEY", tokenGapTimeoutMs: 300 },
        },
        routes: {
          "gemini-only": { targets: [{ provider: "google", model: "g-primary" }] },
          "open-then-gemini": { targets: [{ provider: "open", model: "o-primary" }, { provider: "google", model: "g-backup" }] },
          "gemini-then-open": { targets: [{ provider: "google", model: "g-primary" }, { provider: "open", model: "o-backup", continuation: "prefill" }] },
          "two-gemini-then-open": {
            targets: [
              { provider: "google", model: "g-primary" },
              { provider: "google", model: "g-backup" },
              { provider: "open", model: "o-backup", continuation: "prefill" },
            ],
          },
          "gemini-pair": { targets: [{ provider: "google", model: "g-primary" }, { provider: "google", model: "g-backup" }] },
        },
        prices: Object.fromEntries(
          ["open/o-primary", "open/o-backup", "google/g-primary", "google/g-backup"].map((label) => [
            label,
            { id: `${label}-v1`, inputMicrosPerMTok: 0, outputMicrosPerMTok: 1_000_000 },
          ]),
        ),
        money: {
          shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
          budgetBasis: "cost",
          tenants: { default: { dailyMicros: 1_000_000 } },
        },
      },
      ENV,
    );
    money = config.money as MoneyConfig;
    gateway = createGatewayServer({ config, log, chat: (context) => chat(context) });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  });
  beforeEach(() => {
    ledger = createMemoryLedger();
    chat = createChatHandler({
      env: ENV,
      health: createHealth(),
      random: () => 0,
      money: createMoney({ config: money, store: createMemoryBudgetStore(), ledger, log }),
    });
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

  const streamed = async (route: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: route, stream: true, messages: QUESTION }),
    });
    return { res, events: parseSse(await res.text()) };
  };
  const lastTrace = () => log.entries.filter((entry) => entry.event === "chat").at(-1)?.fields as LogFields;
  const failoverOf = (events: SseEvent[]) => chunksOf(events).find((chunk) => chunk.failover !== undefined)?.failover as Record<string, unknown> | undefined;
  const assertComplete = (res: Response, events: SseEvent[], answer: string) => {
    assert.equal(res.status, 200);
    assert.equal(textOf(events), answer);
    assert.deepEqual(streamContractProblems(events), []);
    assert.equal(lastTrace().outcome, "ok");
  };

  it("never bills from usage it can't trust, in either dialect: the answer arrives whole, its usage is estimated", async () => {
    for (const [route, model] of [["open-then-gemini", "o-primary"], ["gemini-only", "g-primary"]] as const) {
      for (const badUsage of BAD_USAGE) {
        fake.script(model, { badUsage });
        const { res, events } = await streamed(route);
        assertComplete(res, events, DEFAULT_TEXT);
      }
    }
    assert.equal(ledger.rows.length, 2 * BAD_USAGE.length);
    for (const row of ledger.rows) {
      assert.equal(row.usageSource, "estimated", `${row.model}`);
      assert.ok(Number.isSafeInteger(row.inputTokens) && row.inputTokens > 0, `${row.model} input ${row.inputTokens}`);
      assert.ok(Number.isSafeInteger(row.outputTokens) && row.outputTokens > 0, `${row.model} output ${row.outputTokens}`);
      assert.equal(row.detail, "stop", "dropped at the parser: settle never saw a bad count");
    }
    assert.deepEqual(log.entries.filter((entry) => entry.event === "error" || entry.event === "usage_unpriceable"), []);
  });

  it("answers from a gemini target in the caller's OpenAI shape, and records the provider's count", async () => {
    const { res, events } = await streamed("gemini-only");
    assertComplete(res, events, DEFAULT_TEXT);

    const [sent] = fake.requests;
    assert.equal(sent?.dialect, "gemini");
    assert.equal(sent?.headers["x-goog-api-key"], "test-key");
    assert.equal(sent?.headers.authorization, undefined);
    const raw = sent?.raw as Record<string, unknown>;
    assert.deepEqual(raw.systemInstruction, { parts: [{ text: "Be brief." }] });
    assert.deepEqual(raw.contents, [{ role: "user", parts: [{ text: "Tell me about foxes." }] }]);
    assert.deepEqual(raw.generationConfig, { maxOutputTokens: 1_024 });

    const [row] = ledger.rows;
    assert.equal(ledger.rows.length, 1);
    assert.equal(row?.usageSource, "exact");
    assert.equal(row?.outputTokens, 10);
  });

  it("bills a thinking model's hidden tokens: thoughts are in the ledger's output, not in the answer", async () => {
    fake.script("g-primary", { thoughtTokens: 250 });
    const { res, events } = await streamed("gemini-only");
    assertComplete(res, events, DEFAULT_TEXT);
    assert.equal(ledger.rows[0]?.outputTokens, 260);
    assert.equal(ledger.rows[0]?.reasoningTokens, 250, "the ledger says how much of the output was thinking");
    assert.equal(ledger.rows[0]?.costMicros, 260); // $1 per million output tokens: 1 micro-dollar a token
  });

  it("reads a Gemini error status like any other: one retry of a 503, then the next target", async () => {
    fake.script("g-primary", { status: 503 }, { status: 503 });
    const { res, events } = await streamed("gemini-then-open");
    assertComplete(res, events, DEFAULT_TEXT);
    assert.equal(lastTrace().model, "o-backup");
    assert.deepEqual(
      fake.requests.map((request) => request.dialect),
      ["gemini", "gemini", "openai"],
    );
  });

  it("a 400 skips the rest of its dialect, and moves on to a target of another dialect (checkpoint 2)", async () => {
    fake.script("g-primary", { status: 400 });
    const { res, events } = await streamed("two-gemini-then-open");
    assertComplete(res, events, DEFAULT_TEXT);
    assert.deepEqual(
      fake.requests.map((request) => request.model),
      ["g-primary", "o-backup"],
      "g-backup would get the same request, so it isn't called",
    );
    assert.deepEqual(
      log.entries.filter((entry) => entry.event === "attempt").map((entry) => entry.fields.result),
      ["upstream_rejected_request", "skipped_rejected", "answering"],
    );
  });

  it("a 400 with only one dialect left is the caller's: 400, no other target tried", async () => {
    fake.script("g-primary", { status: 400 });
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gemini-pair", stream: true, messages: QUESTION }) });
    assert.equal(res.status, 400);
    const { error } = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(error.code, "upstream_rejected_request");
    assert.match(error.message, /no other target with the same API was tried: google\/g-primary HTTP 400; google\/g-backup skipped \(a target with the same API rejected the request\)/);
    assert.deepEqual(fake.requests.map((request) => request.model), ["g-primary"]);
  });

  it("reads Google's bad-key 400 (API_KEY_INVALID) as our key, like a 401: the next target answers, logged loudly", async () => {
    fake.script("g-primary", { status: 400, errorReason: "API_KEY_INVALID" });
    const { res, events } = await streamed("gemini-pair");
    assertComplete(res, events, DEFAULT_TEXT);
    assert.deepEqual(fake.requests.map((request) => request.model), ["g-primary", "g-backup"]);
    const attempt = log.entries.find((entry) => entry.event === "attempt" && entry.fields.model === "g-primary")?.fields;
    assert.equal(attempt?.result, "upstream_status");
    assert.equal(attempt?.upstreamReason, "API_KEY_INVALID");
    const loud = log.entries.filter((entry) => entry.event === "provider_auth_failed").map((entry) => entry.fields);
    assert.deepEqual(loud, [{ requestId: loud[0]?.requestId, provider: "google", model: "g-primary", upstreamStatus: 400, upstreamReason: "API_KEY_INVALID" }]);
    assert.deepEqual(log.entries.filter((entry) => entry.event === "breaker"), [], "our key says nothing about their health");
  });

  for (const failMode of ["error-event", "end-early", "reset", "stall"] as const) {
    it(`${failMode} on the OpenAI dialect: the Gemini target continues it by instruction`, async () => {
      fake.script("o-primary", dies(failMode));
      fake.script("g-backup", { text: REST });
      const { res, events } = await streamed("open-then-gemini");
      const failover = failoverOf(events);
      assert.equal(failover?.to, "google/g-backup");
      assert.equal(failover?.method, "instruction");
      const seen = DEFAULT_TEXT.slice(0, Number(failover?.seenChars));
      assertComplete(res, events, seen + REST);
      const raw = fake.requests.find((request) => request.model === "g-backup")?.raw as Record<string, unknown>;
      assert.deepEqual(raw.contents, [
        { role: "user", parts: [{ text: "Tell me about foxes." }] },
        { role: "model", parts: [{ text: seen }] },
        { role: "user", parts: [{ text: CONTINUE_INSTRUCTION }] },
      ]);
      assert.equal(ledger.rows.length, 2, "one row per attempt that answered");
    });

    it(`${failMode} on the Gemini dialect: the OpenAI target continues it by prefill`, async () => {
      fake.script("g-primary", dies(failMode));
      fake.script("o-backup", { text: REST });
      const { res, events } = await streamed("gemini-then-open");
      const failover = failoverOf(events);
      assert.equal(failover?.from, "google/g-primary");
      assert.equal(failover?.method, "prefill");
      const seen = DEFAULT_TEXT.slice(0, Number(failover?.seenChars));
      assertComplete(res, events, seen + REST);
      const sent = fake.requests.find((request) => request.model === "o-backup")?.body;
      assert.deepEqual(sent?.messages, [...QUESTION, { role: "assistant", content: seen }]);
      // The broken Gemini attempt sent no final count: its row is the gateway's labelled estimate.
      const broken = ledger.rows.find((row) => row.model === "g-primary");
      assert.equal(broken?.usageSource, "estimated");
    });
  }
});

describe("the wait in Google's 429", () => {
  const RETRY_INFO = "type.googleapis.com/google.rpc.RetryInfo";
  const read = (details: unknown) => readGeminiRateLimit(new Headers(), JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details } }));
  const waitOf = (retryDelay: unknown) => read([{ "@type": RETRY_INFO, retryDelay }]).retryAfterMs;

  it("is read from the RetryInfo detail, among the others Google sends (as on 14 Dec 2026)", () => {
    const details = [
      { "@type": "type.googleapis.com/google.rpc.Help", links: [] },
      { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }] },
      { "@type": RETRY_INFO, retryDelay: "77186s" },
    ];
    assert.deepEqual(read(details), { scope: "account", retryAfterMs: 77_186_000 });
  });

  it("takes a protobuf Duration: whole seconds or up to 9 decimals, rounded up to a millisecond", () => {
    const cases: [string, number][] = [["0s", 0], ["7s", 7_000], ["1.5s", 1_500], ["1.000340012s", 1_001], ["0.000000001s", 1], ["3.100s", 3_100], ["315576000000s", 315_576_000_000_000]];
    for (const [text, ms] of cases) assert.equal(waitOf(text), ms, text);
  });

  it("ignores anything that isn't one", () => {
    const bad = ["", "s", "7", " 7s", "7s ", "7S", "7 s", "-7s", "+7s", "7.s", ".5s", "1.0000000001s", "1e3s", "0x10s", "NaNs", "Infinitys", "315576000001s", "9999999999999s", "7s7s", "७s", 7, null, undefined, {}, ["7s"]];
    for (const value of bad) assert.equal(waitOf(value), undefined, JSON.stringify(value));
  });

  it("takes the longest of several, skipping the unusable, and nothing from another type", () => {
    const info = (retryDelay: unknown) => ({ "@type": RETRY_INFO, retryDelay });
    assert.equal(read([info("5s"), info("later"), info("9s"), info("2s")]).retryAfterMs, 9_000);
    assert.equal(read([{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", retryDelay: "9s" }, { retryDelay: "9s" }]).retryAfterMs, undefined);
  });

  it("is nothing when the body isn't Google's error shape, and the account still rests", () => {
    for (const details of [undefined, null, {}, "77186s", [], [null], ["x"], [7]]) assert.deepEqual(read(details), { scope: "account" }, JSON.stringify(details));
    for (const body of ["", "quota", "null", "[]", '{"error":null}', '{"error":"quota"}', `{"error":{"details":[{"@type":"${RETRY_INFO}","retryDelay":"7`]) {
      assert.deepEqual(readGeminiRateLimit(new Headers(), body), { scope: "account" }, body);
    }
  });
});
