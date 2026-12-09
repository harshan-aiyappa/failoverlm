/**
 * A provider dialect: how one family of APIs is asked for a streamed answer,
 * and how its stream is read back.
 *
 * Everything past this seam is dialect-free. The chain, timers, breakers,
 * continuation, money and telemetry see only an UpstreamCall going out and
 * StreamEvents coming back, so a stream that dies on one dialect can continue
 * on another. HTTP statuses are read the same way for every dialect (see
 * routing/failures.ts); a dialect only decides the request and the stream.
 */
import type { ChatRequest } from "../api/chat-request.ts";
import type { DialectName, Env, ProviderConfig, ResolvedTarget } from "../config.ts";
import { createStreamParser } from "../stream/sse-parser.ts";
import type { StreamParser } from "../stream/sse-parser.ts";
import { buildGeminiCall, createGeminiParser } from "./gemini.ts";
import { buildUpstreamCall } from "./openai-compatible.ts";
import type { UpstreamCall } from "./openai-compatible.ts";

export interface Dialect {
  /** The streamed request for this target. Throws if the provider's key isn't set. */
  buildCall(target: ResolvedTarget, request: ChatRequest, env: Env): UpstreamCall;
  /** A fresh parser for one response body. */
  createParser(): StreamParser;
}

const BY_NAME: Record<DialectName, Dialect> = {
  /** OpenAI chat completions: OpenRouter, Ollama's /v1, the fake provider. */
  openai: { buildCall: buildUpstreamCall, createParser: createStreamParser },
  /** Google's Gemini API (generateContent), as served by AI Studio. */
  gemini: { buildCall: buildGeminiCall, createParser: createGeminiParser },
};

export function dialectOf(provider: ProviderConfig): Dialect {
  return BY_NAME[provider.dialect];
}
