import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSseEncoder } from "../src/stream/sse-encoder.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const meta = { id: "chatcmpl-1", model: "mistral", created: 1_796_709_768 };

describe("SSE encoder", () => {
  it("writes a stream that follows the same contract as the providers", () => {
    const encoder = createSseEncoder(meta);
    const body =
      encoder.delta("Hello") +
      encoder.delta(" there") +
      encoder.finish("stop") +
      encoder.usage({ inputTokens: 10, outputTokens: 2, estimated: false }) +
      encoder.done();
    const events = parseSse(body);
    assert.deepEqual(streamContractProblems(events), []);
    assert.equal(textOf(events), "Hello there");
    assert.deepEqual(chunksOf(events)[0]?.choices, [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }]);
    assert.deepEqual(chunksOf(events).at(-1)?.usage, { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 });
  });

  it("marks estimated usage", () => {
    const usage = chunksOf(parseSse(createSseEncoder(meta).usage({ inputTokens: 8, outputTokens: 3, estimated: true })))[0]?.usage;
    assert.deepEqual(usage, { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11, estimated: true });
  });

  it("writes an error after the stream started in OpenRouter's shape", () => {
    const encoder = createSseEncoder(meta);
    const chunks = chunksOf(parseSse(encoder.delta("The") + encoder.error("all providers failed")));
    assert.deepEqual(chunks[1]?.error, { code: "upstream_error", message: "all providers failed" });
    assert.deepEqual(chunks[1]?.choices, [{ index: 0, delta: { content: "" }, finish_reason: "error" }]);
  });
});
