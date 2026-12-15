/**
 * A provider dialect: how one family of APIs is asked for a streamed answer,
 * and how its stream is read back.
 *
 * Everything past this seam is dialect-free. The chain, timers, breakers,
 * continuation, money and telemetry see only an UpstreamCall going out and
 * StreamEvents coming back, so a stream that dies on one dialect can continue
 * on another. HTTP statuses are read the same way for every dialect (see
 * routing/failures.ts); a dialect decides the request and the stream, and may
 * read its own error bodies for the few cases where the status alone misleads
 * (checkpoint 2: Gemini answers a bad key with 400, not 401). It may also read a
 * 429, because whose limit was hit, or how long to wait, can be in the body only.
 */
import type { ChatRequest } from "../api/chat-request.ts";
import type { DialectName, Env, ProviderConfig, ResolvedTarget } from "../config.ts";
import { createStreamParser } from "../stream/sse-parser.ts";
import type { StreamParser } from "../stream/sse-parser.ts";
import { buildGeminiCall, createGeminiParser, readGeminiError, readGeminiRateLimit } from "./gemini.ts";
import { buildUpstreamCall, readOpenRouterRateLimit } from "./openai-compatible.ts";
import type { UpstreamCall } from "./openai-compatible.ts";

/** An error status that means something else, read from the body: e.g. a bad key sent as 400. */
export interface KnownError {
  /** The status the chain should treat it as. */
  actsAs: 401;
  /** The provider's own reason, safe to log (it names a case, never a value). */
  reason: string;
}

/** What a rate limit covers: every model on the provider account, or only the model that was asked for. */
export type LimitScope = "account" | "model";

/** What a 429 says about itself. */
export interface RateLimit {
  scope: LimitScope;
  /** The wait the body asks for, if it has a usable one. The Retry-After header is read for every dialect. */
  retryAfterMs?: number;
}

export interface Dialect {
  /** The streamed request for this target. Throws if the provider's key isn't set. */
  buildCall(target: ResolvedTarget, request: ChatRequest, env: Env): UpstreamCall;
  /** A fresh parser for one response body. */
  createParser(): StreamParser;
  /** Reads an error body for the cases this dialect knows; undefined means "go by the status". */
  readError?(status: number, body: string): KnownError | undefined;
  /** Reads a 429. Anything it can't recognise is the account's limit: resting too much never hammers a provider. */
  readRateLimit?(headers: Headers, body: string): RateLimit;
}

const BY_NAME: Record<DialectName, Dialect> = {
  /** OpenAI chat completions: OpenRouter, Ollama's /v1, the fake provider. */
  openai: { buildCall: buildUpstreamCall, createParser: createStreamParser, readRateLimit: readOpenRouterRateLimit },
  /** Google's Gemini API (generateContent), as served by AI Studio. */
  gemini: { buildCall: buildGeminiCall, createParser: createGeminiParser, readError: readGeminiError, readRateLimit: readGeminiRateLimit },
};

export function dialectOf(provider: ProviderConfig): Dialect {
  return BY_NAME[provider.dialect];
}
