/**
 * Walkthrough, Stop 17 (dialects, S8): what each dialect sends for the same
 * request, how each reads the end of a stream, and what a 400 from the first
 * target does to a route.
 *
 *   node scripts/walkthrough/stop17.ts
 *
 * No Docker, no Gemini key: the real adapters and parsers, and the fake
 * provider's Gemini mode. On 11 Dec 2026 Google's API, asked with a made-up
 * key, answered HTTP 400 INVALID_ARGUMENT (reason API_KEY_INVALID); with no
 * key, 403. Section 3 scripts the fake to answer the same way.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../../src/api/server.ts";
import type { ChatRequest } from "../../src/api/chat-request.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig, resolveRoute } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { buildGeminiCall, createGeminiParser } from "../../src/providers/gemini.ts";
import { buildUpstreamCall } from "../../src/providers/openai-compatible.ts";
import { createHealth } from "../../src/routing/health.ts";
import { createStreamParser } from "../../src/stream/sse-parser.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";

const ENV = { GEMINI_API_KEY: "dummy-key-for-the-walkthrough" };
const enc = new TextEncoder();

console.log("== 1. One request, two dialects");
{
  const config = parseConfig(
    {
      providers: { gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", dialect: "gemini", apiKeyEnv: "GEMINI_API_KEY" }, ollama: { baseUrl: "http://localhost:11434/v1" } },
      routes: { g: { targets: [{ provider: "gemini", model: "gemini-flash-latest", continuation: "instruction" }] }, o: { targets: [{ provider: "ollama", model: "mistral" }] } },
    },
    ENV,
  );
  const request: ChatRequest = {
    model: "g",
    messages: [
      { role: "system", content: "You are Acme's support assistant." },
      { role: "user", content: "My invoice is wrong." },
      { role: "assistant", content: "Which month?" },
      { role: "system", content: "The customer is on the annual plan." },
      { role: "user", content: "March." },
      { role: "user", content: "Also, I was charged twice." },
    ],
    max_tokens: 200,
    stop: "###",
    seed: 7,
  };
  const g = resolveRoute(config, "g")?.targets[0];
  const o = resolveRoute(config, "o")?.targets[0];
  if (g === undefined || o === undefined) throw new Error("routes didn't resolve");
  const openai = buildUpstreamCall(o, request, ENV);
  const gemini = buildGeminiCall(g, request, ENV);
  console.log(`  OpenAI  ${openai.url}  headers: ${Object.keys(openai.headers).join(", ")}`);
  console.log(`          ${(JSON.parse(openai.body) as { messages: unknown[] }).messages.length} messages, roles as sent`);
  console.log(`  Gemini  ${gemini.url}  headers: ${Object.keys(gemini.headers).join(", ")} (key in a header, not the URL)`);
  const body = JSON.parse(gemini.body) as { systemInstruction: { parts: { text: string }[] }; contents: { role: string; parts: unknown[] }[]; generationConfig: unknown };
  console.log(`          systemInstruction: ${JSON.stringify(body.systemInstruction.parts[0]?.text)}  (the mid-conversation system line moved to the top)`);
  console.log(`          contents: ${body.contents.map((turn) => `${turn.role}×${turn.parts.length}`).join(", ")}  (two user messages in a row became one turn)`);
  console.log(`          generationConfig: ${JSON.stringify(body.generationConfig)}\n`);
}

console.log("== 2. How each parser reads the end of a stream");
const geminiEnd = (chunk: unknown) => {
  const parser = createGeminiParser();
  const events = parser.push(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  const last = events.filter((event) => event.type === "finish" || event.type === "error").map((event) => (event.type === "finish" ? `finish ${event.reason}` : `error`));
  return `${last.join(", ") || "nothing"} · ended cleanly: ${parser.end().endedCleanly}`;
};
const text = (finishReason: string) => ({ candidates: [{ content: { parts: [{ text: "Hello" }] }, finishReason }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } });
for (const reason of ["STOP", "MAX_TOKENS", "SAFETY", "OTHER", "MALFORMED_FUNCTION_CALL", "A_REASON_ADDED_NEXT_YEAR"]) console.log(`  Gemini ${reason.padEnd(26)} → ${geminiEnd(text(reason))}`);
console.log(`  Gemini blockReason, no candidates  → ${geminiEnd({ promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 10 } })}`);
const thinking = createGeminiParser().push(enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "plan…", thought: true }, { text: "Hi" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 500 } })}\n\n`));
console.log(`  Gemini with thinking               → text ${JSON.stringify(thinking.filter((e) => e.type === "delta").map((e) => (e.type === "delta" ? e.text : "")).join(""))}, usage ${JSON.stringify(thinking.find((e) => e.type === "usage"))}`);
for (const reason of ["stop", "length", "end_turn", "tool_calls"]) {
  const parser = createStreamParser();
  const events = parser.push(enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`));
  const end = events.find((event) => event.type === "finish" || event.type === "error");
  console.log(`  OpenAI ${reason.padEnd(26)} → ${end?.type === "finish" ? `finish ${end.reason}` : end?.type ?? "nothing"} · ended cleanly: ${parser.end().endedCleanly}`);
}
console.log("");

console.log("== 3. The gemini-free route (Gemini → local model) when Google answers 400 (checkpoint 2: a bad key, and a request it can't take)");
{
  const fake = await startFakeProvider();
  const config = parseConfig(
    {
      providers: { gemini: { baseUrl: fake.geminiBaseUrl, dialect: "gemini", apiKeyEnv: "GEMINI_API_KEY" }, local: { baseUrl: fake.baseUrl } },
      routes: {
        "gemini-free": { targets: [{ provider: "gemini", model: "gemini-flash-latest", continuation: "instruction" }, { provider: "local", model: "mistral", continuation: "prefill" }] },
        "openai-pair": { targets: [{ provider: "local", model: "hosted" }, { provider: "local", model: "mistral", continuation: "prefill" }] },
      },
    },
    ENV,
  );
  const log = memoryLogger();
  const health = createHealth();
  const gateway = createGatewayServer({ config, log, chat: createChatHandler({ env: ENV, health }) });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  const ask = async (route: string) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: route, messages: [{ role: "user", content: "Hi" }] }) });
    const reply = (await res.json()) as { model?: string; error?: { code: string | null } };
    return `${res.status} ${reply.error?.code ?? `from ${reply.model}`}`;
  };
  const results: string[] = [];
  for (let i = 0; i < 6; i++) {
    fake.script("gemini-flash-latest", { status: 400, errorReason: "API_KEY_INVALID" });
    fake.script("mistral", { text: "Hello!" });
    results.push(await ask("gemini-free"));
  }
  const calls = (model: string) => fake.requests.filter((request) => request.model === model).length;
  console.log(`  a bad key (400, reason API_KEY_INVALID), 6 requests → ${[...new Set(results)].join(", ")} ×6; Gemini was called ${calls("gemini-flash-latest")} times, the local model ${calls("mistral")}`);
  const breakers = log.entries.filter((entry) => entry.event === "breaker").length;
  const loud = log.entries.filter((entry) => entry.event === "provider_auth_failed");
  console.log(`  it acts as a 401: breaker changes ${breakers} (our key, not their health), and ${loud.length} provider_auth_failed lines (status ${loud[0]?.fields.upstreamStatus}, reason ${loud[0]?.fields.upstreamReason})`);
  fake.reset();
  log.entries.length = 0;
  fake.script("gemini-flash-latest", { status: 400 });
  fake.script("mistral", { text: "Hello!" });
  const rejected = await ask("gemini-free");
  const attempts = log.entries.filter((entry) => entry.event === "attempt").map((entry) => `${String(entry.fields.model)} ${String(entry.fields.result)}`);
  console.log(`  a request Gemini can't take (plain 400) → ${rejected}: ${attempts.join(", ")} (no other Gemini target is tried; another API is)`);
  fake.reset();
  fake.script("hosted", { status: 401 });
  fake.script("mistral", { text: "Hello!" });
  console.log(`  the same bad key on an OpenAI-dialect target (401) → ${await ask("openai-pair")}: it moves on`);
  gateway.closeAllConnections();
  gateway.close();
  await fake.close();
}
