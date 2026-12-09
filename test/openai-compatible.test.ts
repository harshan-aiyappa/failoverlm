import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRequest } from "../src/api/chat-request.ts";
import type { ResolvedTarget } from "../src/config.ts";
import { buildUpstreamCall } from "../src/providers/openai-compatible.ts";

const TIMERS = { dialect: "openai", firstTokenTimeoutMs: 10_000, tokenGapTimeoutMs: 10_000 } as const;
const ollama: ResolvedTarget = {
  providerName: "ollama",
  provider: { baseUrl: "http://localhost:11434/v1/", ...TIMERS },
  model: "mistral",
  continuation: "prefill",
};
const openrouter: ResolvedTarget = {
  providerName: "openrouter",
  provider: { baseUrl: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY", ...TIMERS },
  model: "google/gemma-4-26b-a4b-it:free",
  continuation: "instruction",
};
const request: ChatRequest = {
  model: "default",
  messages: [{ role: "user", content: "hi" }],
  stream: false,
  temperature: 0,
  max_tokens: 50,
};

describe("OpenAI-compatible upstream call", () => {
  it("sends the target's model, always streams with usage, and forwards only known parameters", () => {
    const call = buildUpstreamCall(ollama, request, {});
    assert.equal(call.url, "http://localhost:11434/v1/chat/completions");
    assert.deepEqual(call.headers, { "content-type": "application/json", accept: "text/event-stream" });
    assert.deepEqual(JSON.parse(call.body), {
      model: "mistral",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0,
      max_tokens: 50,
    });
  });

  it("adds the key from the environment, in the header only", () => {
    const call = buildUpstreamCall(openrouter, request, { OPENROUTER_API_KEY: "sk-test" });
    assert.equal(call.url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(call.headers.authorization, "Bearer sk-test");
    assert.ok(!call.body.includes("sk-test"));
  });

  it("refuses to call without the key", () => {
    assert.throws(() => buildUpstreamCall(openrouter, request, {}), /needs OPENROUTER_API_KEY/);
  });
});
