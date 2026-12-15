import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRequest } from "../src/api/chat-request.ts";
import type { ResolvedTarget } from "../src/config.ts";
import { buildUpstreamCall, readOpenRouterRateLimit } from "../src/providers/openai-compatible.ts";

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

describe("whose limit a 429 is", () => {
  const scopeOf = (metadata: unknown, headers: Record<string, string> = {}) =>
    readOpenRouterRateLimit(new Headers(headers), JSON.stringify({ error: { message: "Provider returned error", code: 429, metadata } })).scope;

  it("one model's: a real 429 from OpenRouter's free tier (15 Dec 2026)", () => {
    const real = {
      raw: "google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/default/byok",
      provider_name: "Google AI Studio",
      is_byok: false,
      provider_error_code: "429",
      limit_source: "upstream_provider_shared_pool",
    };
    assert.equal(scopeOf(real), "model");
  });

  const cases: [string, unknown, Record<string, string>, "account" | "model"][] = [
    ["the documented provider error: provider_code", { error_type: "rate_limit_exceeded", provider_code: "rate_limited" }, {}, "model"],
    ["a provider's name and no limit_source", { provider_name: "Google AI Studio" }, {}, "model"],
    ["the documented platform error: no provider in it", { error_type: "rate_limit_exceeded" }, {}, "account"],
    ["a provider_name that is null", { provider_name: null }, {}, "account"],
    ["a provider_name that is empty", { provider_name: "" }, {}, "account"],
    ["a limit_source that isn't the upstream provider", { limit_source: "openrouter_account", provider_name: "Google AI Studio" }, {}, "account"],
    ["a limit_source of the wrong type", { limit_source: 7, provider_name: "Google AI Studio" }, {}, "account"],
    ["X-RateLimit headers, whatever the body says", { limit_source: "upstream_provider_shared_pool" }, { "X-RateLimit-Remaining": "0" }, "account"],
    ["no metadata", undefined, {}, "account"],
    ["metadata that is null", null, {}, "account"],
    ["metadata that is text", "upstream_provider", {}, "account"],
  ];
  for (const [name, metadata, headers, expected] of cases) {
    it(`${expected === "model" ? "one model's" : "the account's"}: ${name}`, () => assert.equal(scopeOf(metadata, headers), expected));
  }

  it("the account's: a body that isn't the expected JSON", () => {
    for (const body of ["", "Too Many Requests", "null", "[]", '"text"', '{"error":null}', '{"error":"rate limited"}', '{"error":{"metadata":{"provider_name":"Goo']) {
      assert.equal(readOpenRouterRateLimit(new Headers(), body).scope, "account", body);
    }
  });
});
