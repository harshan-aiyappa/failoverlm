import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_TEXT, SCENARIO_HEADER, startFakeProvider, tokenize } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { chunksOf, contentChunkCount, parseSse, textOf } from "./helpers/sse.ts";

const MESSAGES = [{ role: "user", content: "Say something." }];

describe("tokenize", () => {
  it("joins back to the original text", () => {
    for (const text of [DEFAULT_TEXT, "  leading and trailing  ", "a,b;c", "नमस्ते दुनिया", "ನಮಸ್ಕಾರ ಜಗತ್ತು!", "line\nbreak", ""]) {
      assert.equal(tokenize(text).join(""), text);
    }
  });

  it("splits like the recorded stream: words with their leading space, punctuation alone", () => {
    assert.deepEqual(tokenize(" Hello there!"), [" Hello", " there", "!"]);
    assert.equal(tokenize(DEFAULT_TEXT).length, 10);
  });
});

describe("fake provider", () => {
  let fake: FakeProvider;

  before(async () => {
    fake = await startFakeProvider();
  });
  afterEach(() => fake.reset());
  after(() => fake.close());

  function chat(body: Record<string, unknown>, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}) {
    return fetch(`${fake.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...init.headers },
      body: JSON.stringify({ messages: MESSAGES, ...body }),
      signal: init.signal,
    });
  }

  describe("happy path", () => {
    it("streams the text token by token, then a finish chunk, then [DONE]", async () => {
      fake.script("m", { text: "Hello there, Harshan." });
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);

      const events = parseSse(await res.text());
      assert.equal(textOf(events), "Hello there, Harshan.");
      const chunks = chunksOf(events);
      assert.deepEqual((chunks[0]?.choices as unknown[])[0], {
        index: 0,
        delta: { role: "assistant", content: "Hello" },
        finish_reason: null,
      });
      assert.deepEqual((chunks.at(-1)?.choices as unknown[])[0], { index: 0, delta: {}, finish_reason: "stop" });
      assert.equal(events.at(-1)?.data, "[DONE]");
    });

    it("sends a usage chunk only when stream_options.include_usage is set", async () => {
      const withUsage = parseSse(await (await chat({ model: "m", stream: true, stream_options: { include_usage: true } })).text());
      const last = chunksOf(withUsage).at(-1);
      assert.deepEqual(last?.choices, []);
      assert.deepEqual(last?.usage, { prompt_tokens: 4, completion_tokens: 10, total_tokens: 14 });

      const without = parseSse(await (await chat({ model: "m", stream: true })).text());
      assert.ok(chunksOf(without).every((chunk) => chunk.usage === undefined));
    });

    it("answers without streaming when stream is not set", async () => {
      const res = await chat({ model: "m" });
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.object, "chat.completion");
      assert.deepEqual((body.choices as unknown[])[0], {
        index: 0,
        message: { role: "assistant", content: DEFAULT_TEXT },
        finish_reason: "stop",
      });
      assert.deepEqual(body.usage, { prompt_tokens: 4, completion_tokens: 10, total_tokens: 14 });
    });

    it("uses the scripted finish_reason", async () => {
      fake.script("m", { finishReason: "length" });
      const chunks = chunksOf(parseSse(await (await chat({ model: "m", stream: true })).text()));
      assert.equal((chunks.at(-1)?.choices as { finish_reason: string }[])[0]?.finish_reason, "length");
    });

    it("stops at max_tokens with finish_reason length, as a real provider does", async () => {
      const streamed = parseSse(await (await chat({ model: "m", stream: true, max_tokens: 3, stream_options: { include_usage: true } })).text());
      assert.equal(textOf(streamed), "The quick brown");
      const chunks = chunksOf(streamed);
      assert.equal((chunks.at(-2)?.choices as { finish_reason: string }[])[0]?.finish_reason, "length");
      assert.equal((chunks.at(-1)?.usage as { completion_tokens: number }).completion_tokens, 3);

      const once = (await (await chat({ model: "m", max_tokens: 3 })).json()) as { choices: { message: { content: string }; finish_reason: string }[] };
      assert.deepEqual([once.choices[0]?.message.content, once.choices[0]?.finish_reason], ["The quick brown", "length"]);
      const roomy = chunksOf(parseSse(await (await chat({ model: "m", stream: true, max_tokens: 10 })).text()));
      assert.equal((roomy.at(-1)?.choices as { finish_reason: string }[])[0]?.finish_reason, "stop");
    });

    it("counts thinking inside max_tokens, as both APIs document; the answer gets what's left (checkpoint 2)", async () => {
      const usageOf = async (scenario: Record<string, unknown>) => {
        fake.script("m", scenario);
        const events = parseSse(await (await chat({ model: "m", stream: true, max_tokens: 12, stream_options: { include_usage: true } })).text());
        const chunks = chunksOf(events);
        const usage = chunks.at(-1)?.usage as { completion_tokens: number; completion_tokens_details?: { reasoning_tokens: number } };
        const finish = (chunks.at(-2)?.choices as { finish_reason: string }[])[0]?.finish_reason;
        return [textOf(events), finish, usage.completion_tokens, usage.completion_tokens_details?.reasoning_tokens];
      };
      // 12 tokens of room: 2 of thinking leaves 10, the whole answer.
      assert.deepEqual(await usageOf({ thoughtTokens: 2 }), [DEFAULT_TEXT, "stop", 12, 2]);
      // 9 of thinking leaves 3: the answer is cut, with finish length.
      assert.deepEqual(await usageOf({ thoughtTokens: 9 }), ["The quick brown", "length", 12, 9]);
      // A provider that doesn't hold thinking to max_tokens: the full answer, and the thoughts on top.
      assert.deepEqual(await usageOf({ thoughtTokens: 9, thoughtsBeyondMaxTokens: true }), [DEFAULT_TEXT, "stop", 19, 9]);
    });

    it("sends thinking chunks while it waits, with no answer text in them (checkpoint 2)", async () => {
      fake.script("m", { firstTokenDelayMs: 120, thinkingEveryMs: 40 });
      const chunks = chunksOf(parseSse(await (await chat({ model: "m", stream: true })).text()));
      const deltas = chunks.map((chunk) => (chunk.choices as { delta: { content?: string; reasoning?: string } }[])[0]?.delta);
      const thinking = deltas.filter((delta) => delta?.reasoning !== undefined);
      assert.equal(thinking.length, 3);
      assert.ok(thinking.every((delta) => delta?.content === ""));
    });
  });

  describe("errors before the stream starts", () => {
    it("returns 429 with Retry-After and an OpenAI-style error body", async () => {
      fake.script("m", { status: 429, retryAfterSeconds: 7 });
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), "7");
      const body = (await res.json()) as { error: { type: string; code: number } };
      assert.equal(body.error.type, "rate_limit_error");
      assert.equal(body.error.code, 429);
    });

    it("returns a 429 as OpenRouter sends it: its own limit in headers, a provider's in the body", async () => {
      fake.script("m", { status: 429, rateLimit: "account" }, { status: 429, rateLimit: "upstream", retryAfterSeconds: 7 });
      const own = await chat({ model: "m", stream: true });
      assert.equal(own.status, 429);
      assert.equal(own.headers.get("x-ratelimit-remaining"), "0");
      assert.deepEqual(((await own.json()) as { error: { metadata: unknown } }).error.metadata, { error_type: "rate_limit_exceeded" });
      const upstream = await chat({ model: "m", stream: true });
      assert.equal(upstream.status, 429);
      assert.equal(upstream.headers.get("x-ratelimit-remaining"), null);
      assert.equal(upstream.headers.get("retry-after"), "7");
      const { error } = (await upstream.json()) as { error: { metadata: Record<string, unknown> } };
      assert.equal(error.metadata.limit_source, "upstream_provider_shared_pool");
    });

    it("returns 503 without Retry-After when none is scripted", async () => {
      fake.script("m", { status: 503 });
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), null);
      await res.body?.cancel();
    });
  });

  describe("failures in the middle of the stream", () => {
    it("error-event: a 200, some tokens, then an error inside the stream and no [DONE]", async () => {
      fake.script("m", { failAfterTokens: 3, failMode: "error-event" });
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 200, "the status code cannot warn you: the error comes after it");

      const events = parseSse(await res.text());
      assert.equal(textOf(events), "The quick brown");
      const last = chunksOf(events).at(-1);
      assert.deepEqual(last?.error, { code: "server_error", message: "Provider disconnected unexpectedly" });
      assert.equal((last?.choices as { finish_reason: string }[])[0]?.finish_reason, "error");
      assert.ok(events.every((event) => event.data !== "[DONE]"));
    });

    it("end-early: the body ends cleanly with no finish_reason and no [DONE]", async () => {
      fake.script("m", { failAfterTokens: 2, failMode: "end-early" });
      const events = parseSse(await (await chat({ model: "m", stream: true })).text());
      assert.equal(textOf(events), "The quick");
      const finishes = chunksOf(events).filter(
        (chunk) => (chunk.choices as { finish_reason: unknown }[])[0]?.finish_reason !== null,
      );
      assert.equal(finishes.length, 0);
      assert.ok(events.every((event) => event.data !== "[DONE]"));
    });

    it("reset: reading the body fails part way", async () => {
      fake.script("m", { failAfterTokens: 2, failMode: "reset" });
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 200);
      await assert.rejects(res.text(), TypeError);
    });

    it("stall: tokens stop, the connection stays open, and only the client can end it", async () => {
      fake.script("m", { failAfterTokens: 2, failMode: "stall" });
      const client = new AbortController();
      const res = await chat({ model: "m", stream: true }, { signal: client.signal });
      assert.ok(res.body);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (contentChunkCount(parseSse(text)) < 2) {
        const { value, done } = await reader.read();
        assert.equal(done, false, "the stream ended instead of stalling");
        text += decoder.decode(value, { stream: true });
      }

      const next = reader.read();
      const outcome = await Promise.race([next.then(() => "more data"), sleep(150).then(() => "silence")]);
      assert.equal(outcome, "silence");

      client.abort();
      await assert.rejects(next, { name: "AbortError" });
    });

    it("failMode alone breaks before the first token", async () => {
      fake.script("m", { failMode: "end-early" });
      const events = parseSse(await (await chat({ model: "m", stream: true })).text());
      assert.deepEqual(events, []);
    });

    it("without streaming, a mid-answer failure becomes a 502", async () => {
      fake.script("m", { failAfterTokens: 3, failMode: "error-event" });
      const res = await chat({ model: "m" });
      assert.equal(res.status, 502);
      await res.body?.cancel();
    });
  });

  describe("timing", () => {
    it("holds the headers until the first token when there are no keep-alives", async () => {
      fake.script("m", { firstTokenDelayMs: 150 });
      const start = performance.now();
      const res = await chat({ model: "m", stream: true });
      const headersAfter = performance.now() - start;
      await res.text();
      assert.ok(headersAfter >= 140, `headers arrived after ${headersAfter.toFixed(0)} ms`);
    });

    it("sends headers at once and keep-alive comments while the first token is pending", async () => {
      fake.script("m", { firstTokenDelayMs: 300, keepAliveEveryMs: 50 });
      const start = performance.now();
      const res = await chat({ model: "m", stream: true });
      const headersAfter = performance.now() - start;
      const events = parseSse(await res.text());
      assert.ok(headersAfter < 250, `headers arrived after ${headersAfter.toFixed(0)} ms`);

      const firstData = events.findIndex((event) => event.data !== undefined);
      const keepAlives = events.slice(0, firstData).filter((event) => event.comments.length > 0);
      assert.ok(keepAlives.length >= 3, `only ${keepAlives.length} keep-alives`);
      assert.equal(textOf(events), DEFAULT_TEXT);
    });

    it("spaces tokens by tokenDelayMs", async () => {
      fake.script("m", { text: "one two three four five", tokenDelayMs: 40 });
      const start = performance.now();
      await (await chat({ model: "m", stream: true })).text();
      const elapsed = performance.now() - start;
      assert.ok(elapsed >= 150, `5 tokens with 40 ms gaps took ${elapsed.toFixed(0)} ms`);
    });
  });

  describe("scripting and recording", () => {
    it("hands out scripted scenarios in order, per model, then falls back to the default", async () => {
      fake.script("a", { text: "first" }, { text: "second" });
      fake.script("b", { status: 500 });

      const answer = async (model: string) => {
        const res = await chat({ model, stream: true });
        return res.status === 200 ? textOf(parseSse(await res.text())) : `status ${res.status}`;
      };
      assert.equal(await answer("a"), "first");
      assert.equal(await answer("b"), "status 500");
      assert.equal(await answer("a"), "second");
      assert.equal(await answer("a"), DEFAULT_TEXT);
    });

    it("records each request with its body, headers and scenario", async () => {
      fake.script("m", { text: "ok" });
      await (await chat({ model: "m", stream: true, temperature: 0 }, { headers: { authorization: "Bearer test-key" } })).text();

      assert.equal(fake.requests.length, 1);
      const [recorded] = fake.requests;
      assert.equal(recorded?.model, "m");
      assert.equal(recorded?.stream, true);
      assert.equal(recorded?.body.temperature, 0);
      assert.deepEqual(recorded?.body.messages, MESSAGES);
      assert.equal(recorded?.headers.authorization, "Bearer test-key");
      assert.deepEqual(recorded?.scenario, { text: "ok" });
    });

    it("a continuing scenario sends only the rest of its text after a partial answer (prefill or instruction)", async () => {
      const answer = async (messages: unknown[]) => {
        fake.script("m", { continues: true });
        return textOf(parseSse(await (await chat({ model: "m", stream: true, messages })).text()));
      };
      const user = { role: "user", content: "Tell me about foxes." };
      assert.equal(await answer([user, { role: "assistant", content: "The quick" }]), " brown fox jumps over the lazy dog.");
      assert.equal(await answer([user, { role: "assistant", content: "The quick" }, { role: "user", content: "Continue." }]), " brown fox jumps over the lazy dog.");
      assert.equal(await answer([user, { role: "assistant", content: "Something else" }]), DEFAULT_TEXT, "not its text: all of it");
      assert.equal(await answer([user]), DEFAULT_TEXT);
    });

    it("takes a scenario from the x-fake-scenario header, ahead of the script", async () => {
      fake.script("m", { text: "scripted" });
      const res = await chat({ model: "m", stream: true }, { headers: { [SCENARIO_HEADER]: '{"status":503}' } });
      assert.equal(res.status, 503);
      await res.body?.cancel();
      assert.equal(textOf(parseSse(await (await chat({ model: "m", stream: true })).text())), "scripted");
    });

    it("rejects a bad scenario header with a 400 that says what is wrong", async () => {
      for (const [header, message] of [
        ["not json", "x-fake-scenario is not valid JSON"],
        ['{"failMode":"explode"}', 'x-fake-scenario: scenario field "failMode" must be one of error-event, end-early, reset, stall'],
        ['{"badUsage":"zero"}', 'x-fake-scenario: scenario field "badUsage" must be one of null, text, negative, fraction, missing, huge'],
        ['{"rateLimit":"mine"}', 'x-fake-scenario: scenario field "rateLimit" must be one of account, upstream'],
        ['{"delay":5}', 'x-fake-scenario: unknown scenario field "delay"'],
        ['{"tokenDelayMs":-1}', 'x-fake-scenario: scenario field "tokenDelayMs" must be a whole number, 0 or more'],
      ] as const) {
        const res = await chat({ model: "m", stream: true }, { headers: { [SCENARIO_HEADER]: header } });
        assert.equal(res.status, 400);
        assert.equal(((await res.json()) as { error: { message: string } }).error.message, message);
      }
    });

    it("refuses to script an invalid scenario", () => {
      assert.throws(() => fake.script("m", { status: 42 }), /must be an HTTP status/);
    });

    it("reset clears scripts and recorded requests", async () => {
      fake.script("m", { status: 500 });
      await (await chat({ model: "other", stream: true })).text();
      fake.reset();
      assert.equal(fake.requests.length, 0);
      const res = await chat({ model: "m", stream: true });
      assert.equal(res.status, 200);
      await res.text();
    });
  });

  describe("bad requests", () => {
    it("rejects what a real provider would reject", async () => {
      const post = (body: string) =>
        fetch(`${fake.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const cases: [Promise<Response>, number, string][] = [
        [post("{"), 400, "body is not valid JSON"],
        [post("[]"), 400, "body must be a JSON object"],
        [post('{"messages":[{"role":"user","content":"hi"}]}'), 400, "model is required"],
        [post('{"model":"m","messages":[]}'), 400, "messages must be a non-empty array"],
        [post('{"model":"m","messages":[{"content":"hi"}]}'), 400, "each message needs a role"],
        [post('{"model":"m","stream":"yes","messages":[{"role":"user"}]}'), 400, "stream must be true or false"],
        [fetch(`${fake.baseUrl}/models`), 404, "no route for GET /v1/models"],
      ];
      for (const [response, status, message] of cases) {
        const res = await response;
        assert.equal(res.status, status);
        assert.equal(((await res.json()) as { error: { message: string } }).error.message, message);
      }
      assert.equal(fake.requests.length, 0, "rejected requests are not recorded");
    });
  });

  it("close() ends stalled connections instead of hanging", async () => {
    const own = await startFakeProvider({ defaultScenario: { failAfterTokens: 1, failMode: "stall" } });
    const res = await fetch(`${own.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", stream: true, messages: MESSAGES }),
    });
    const reading = res.text();
    await sleep(50);
    await own.close();
    await assert.rejects(reading);
  });
});

describe("fake provider, Gemini mode", () => {
  let fake: FakeProvider;
  before(async () => {
    fake = await startFakeProvider();
  });
  afterEach(() => fake.reset());
  after(() => fake.close());

  const generate = (model: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${fake.geminiBaseUrl}/models/${model}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Say something." }] }], ...body }),
    });
  const eventsOf = async (res: Response) => chunksOf(parseSse(await res.text()));

  it("streams Gemini events, ends with a finish reason and usage, and sends no [DONE]", async () => {
    const res = await generate("g", { generationConfig: { maxOutputTokens: 3 } });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(!body.includes("[DONE]"));
    const events = chunksOf(parseSse(body));
    const text = events
      .flatMap((event) => (event.candidates as { content: { parts: { text: string }[] } }[])[0]?.content.parts ?? [])
      .map((part) => part.text)
      .join("");
    assert.equal(text, "The quick brown");
    const last = events.at(-1) as { candidates: { finishReason: string }[]; usageMetadata: Record<string, number> };
    assert.equal(last.candidates[0]?.finishReason, "MAX_TOKENS");
    assert.deepEqual(last.usageMetadata, { promptTokenCount: 4, candidatesTokenCount: 3, totalTokenCount: 7 });
    assert.equal(fake.requests[0]?.dialect, "gemini");
    assert.equal(fake.requests[0]?.model, "g");
  });

  it("reports thinking apart from the answer, and errors in Google's shape", async () => {
    const thinking = await eventsOf(await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ thoughtTokens: 30 }) }));
    assert.equal((thinking.at(-1)?.usageMetadata as Record<string, number>).thoughtsTokenCount, 30);

    const limited = await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ status: 429 }) });
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: { code: 429, message: "scripted error 429", status: "RESOURCE_EXHAUSTED" } });

    const withWait = await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ status: 429, retryDelay: "77186s" }) });
    assert.equal(withWait.headers.get("retry-after"), null, "Google sends the wait in the body only");
    assert.deepEqual(((await withWait.json()) as { error: { details: unknown } }).error.details, [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "77186s" }]);

    const broken = await eventsOf(await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ failAfterTokens: 2 }) }));
    assert.deepEqual(broken.at(-1)?.error, { code: 500, message: "Provider disconnected unexpectedly", status: "INTERNAL" });
  });

  it("sends thinking as thought parts while it waits, and an API_KEY_INVALID reason when scripted (checkpoint 2)", async () => {
    const events = await eventsOf(await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ firstTokenDelayMs: 120, thinkingEveryMs: 40 }) }));
    const parts = events.flatMap((event) => (event.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] } }[] | undefined)?.[0]?.content?.parts ?? []);
    const thoughts = parts.filter((part) => part.thought === true);
    assert.equal(thoughts.length, 3);
    assert.equal(parts.filter((part) => part.thought !== true).map((part) => part.text).join(""), DEFAULT_TEXT, "thought parts are never the answer");

    const badKey = await generate("g", {}, { [SCENARIO_HEADER]: JSON.stringify({ status: 400, errorReason: "API_KEY_INVALID" }) });
    assert.equal(badKey.status, 400);
    const { error } = (await badKey.json()) as { error: { status: string; details: { reason: string }[] } };
    assert.equal(error.status, "INVALID_ARGUMENT");
    assert.equal(error.details[0]?.reason, "API_KEY_INVALID");
  });

  it("refuses a malformed Gemini body the way the API names it", async () => {
    const res = await generate("g", { contents: [{ role: "assistant", parts: [{ text: "x" }] }] });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /either 'user' or 'model'/);
  });
});
