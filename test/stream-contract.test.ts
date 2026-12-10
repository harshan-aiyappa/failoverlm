/**
 * Contract test: the fake and real providers must follow the same stream rules.
 *
 * Fixtures in test/fixtures/ are real streams, recorded once and checked in.
 * When a provider is added, record a stream, add the file to FIXTURES, and the
 * same rules run against it. Ollama (8 Dec) and OpenRouter (10 Dec) are recorded;
 * Gemini waits for a free key.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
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
  it("a recorded Gemini stream reads cleanly through the gemini parser", {
    todo: "record one real streamGenerateContent body once a GEMINI_API_KEY exists (free tier, synthetic text only)",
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
