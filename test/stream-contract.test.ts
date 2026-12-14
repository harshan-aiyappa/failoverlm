/**
 * Contract test: the fake and real providers must follow the same stream rules.
 *
 * Fixtures in test/fixtures/ are real streams, recorded once and checked in.
 * When a provider is added, record a stream, add the file to FIXTURES, and the
 * same rules run against it. Ollama (8 Dec) and OpenRouter (10 Dec) are recorded.
 * Gemini (14 Dec) speaks its own dialect, so its recording is read by the Gemini
 * parser, with two real error bodies from the same session.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { createGeminiParser, readGeminiError } from "../src/providers/gemini.ts";
import type { StreamEvent } from "../src/stream/sse-parser.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const FIXTURES = [
  { file: "ollama-openai-stream.sse", text: " Hello there!" },
  // A thinking model: 155 reasoning tokens stream first, and never reach the answer.
  { file: "openrouter-nemotron-stream.sse", text: "Hello there!" },
];

describe("stream contract", () => {
  // gemini-flash-latest (served as gemini-3.8-flash), free tier, synthetic text, 14 Dec 2026, requested by
  // buildGeminiCall itself. What it shows: usageMetadata on every event; the whole answer in the first
  // event; thinking billed (231 tokens) but not streamed; the finish in an event with an empty text part.
  it("a recorded Gemini stream reads cleanly through the gemini parser", async () => {
    const body = new Uint8Array(await readFile(new URL("fixtures/gemini-flash-stream.sse", import.meta.url)));
    // Whole, then in 7-byte pieces as a network might deliver it: an event split across reads still parses.
    for (const size of [body.length, 7]) {
      const parser = createGeminiParser();
      const events: StreamEvent[] = [];
      for (let start = 0; start < body.length; start += size) events.push(...parser.push(body.subarray(start, start + size)));
      assert.deepEqual(events, [
        { type: "delta", text: "Welcome to the team, Sam, we're so excited to have you with us!" },
        { type: "finish", reason: "stop" },
        // Output is the answer plus the thinking (18 + 231): thinking is billed as output (ADR 0008, decision 7).
        { type: "usage", inputTokens: 22, outputTokens: 249, reasoningTokens: 231 },
      ]);
      assert.deepEqual(parser.end(), { endedCleanly: true });
    }
  });

  it("reads Gemini's real error bodies by their status: a 503 at high demand, a 400 for a bad temperature", () => {
    // Both came back before any event, with a JSON body (the 503 labelled text/event-stream). Neither is a key
    // problem, so the chain goes by the status: a 503 is retried once, then the next target; a 400 skips the dialect.
    const unavailable = JSON.stringify({ error: { code: 503, message: "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.", status: "UNAVAILABLE" } });
    const badTemperature = JSON.stringify({ error: { code: 400, message: "* GenerateContentRequest.generation_config.temperature: temperature must be in the range [0.0, 2.0].", status: "INVALID_ARGUMENT" } });
    assert.equal(readGeminiError(503, unavailable), undefined);
    assert.equal(readGeminiError(400, badTemperature), undefined);
  });

  for (const fixture of FIXTURES) {
    it(`holds for the recorded ${fixture.file}`, async () => {
      const body = await readFile(new URL(`fixtures/${fixture.file}`, import.meta.url), "utf8");
      const events = parseSse(body);
      assert.deepEqual(streamContractProblems(events), []);
      assert.equal(textOf(events), fixture.text);
    });
  }

  describe("the fake", () => {
    let fake: FakeProvider;
    before(async () => {
      fake = await startFakeProvider();
    });
    after(() => fake.close());

    const stream = async (body: Record<string, unknown>) => {
      const res = await fetch(`${fake.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "m", stream: true, messages: [{ role: "user", content: "hi" }], ...body }),
      });
      return parseSse(await res.text());
    };

    it("holds for a normal stream", async () => {
      assert.deepEqual(streamContractProblems(await stream({})), []);
    });

    it("holds with a usage chunk", async () => {
      assert.deepEqual(streamContractProblems(await stream({ stream_options: { include_usage: true } })), []);
    });

    it("holds with keep-alive comments", async () => {
      fake.script("m", { firstTokenDelayMs: 60, keepAliveEveryMs: 20 });
      assert.deepEqual(streamContractProblems(await stream({})), []);
    });

    it("catches a broken stream (so the rules are not empty)", async () => {
      fake.script("m", { failAfterTokens: 2, failMode: "end-early" });
      assert.deepEqual(streamContractProblems(await stream({})), [
        "the stream does not end with data: [DONE]",
        "no chunk carries a finish_reason",
      ]);
    });
  });
});
