/**
 * Builds the upstream call for any OpenAI-compatible provider: OpenRouter,
 * Ollama's /v1 endpoint, and the fake provider all speak this dialect.
 *
 * Plain fetch, no provider SDK: SDKs retry on their own (twice by default for
 * OpenAI's), and retries belong to the gateway's chain, where each one is
 * counted against the deadline and the retry budget.
 */
import { FORWARDED_PARAMETERS } from "../api/chat-request.ts";
import type { ChatRequest } from "../api/chat-request.ts";
import type { Env, ResolvedTarget } from "../config.ts";
import type { RateLimit } from "./dialect.ts";

export interface UpstreamCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * Upstream calls always stream, with usage, even when the client asked for a
 * single JSON reply: a failure part way through is then visible (and, from S3,
 * survivable), and the token counts come from the provider instead of a guess.
 */
export function buildUpstreamCall(target: ResolvedTarget, request: ChatRequest, env: Env): UpstreamCall {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  const keyEnv = target.provider.apiKeyEnv;
  if (keyEnv !== undefined) {
    const key = env[keyEnv];
    if (!key) throw new Error(`provider "${target.providerName}" needs ${keyEnv}, which is not set`);
    headers.authorization = `Bearer ${key}`;
  }

  const body: Record<string, unknown> = {
    model: target.model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  for (const name of FORWARDED_PARAMETERS) {
    if (request[name] !== undefined) body[name] = request[name];
  }
  // The target's setting, never the caller's (ADR 0010, decision 10). Checked against Ollama, where
  // "none" turns Qwen3's thinking off (D0); other OpenAI-compatible providers aren't checked yet.
  if (target.reasoning !== undefined) body.reasoning_effort = target.reasoning;

  return {
    url: `${target.provider.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    headers,
    body: JSON.stringify(body),
  };
}

/** OpenRouter's own free-model limit comes with these headers (its documentation, read 15 Dec 2026). */
const OWN_LIMIT_HEADERS = ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"];

/**
 * Whose limit a 429 is. OpenRouter sends the same status for two different things:
 * - its own limit on our key (free models per minute or per day): every free model is refused, so the
 *   account rests;
 * - a limit at the company serving one model, passed on ("Provider returned error"): the key is fine
 *   and the other models can still answer, so only this model rests.
 *
 * The second is recognised only when the body says so: `metadata.limit_source` names the upstream
 * provider (seen on real 429s on 15 Dec 2026; not in the documentation for a 429), or, without that
 * field, `metadata` carries the refusing provider's name or its own error code (`provider_code`,
 * documented). Signs of both, or of neither, mean the account, which is what every 429 meant before.
 * Other OpenAI-compatible servers (Ollama) don't send `metadata`, so theirs is always the account's.
 */
export function readOpenRouterRateLimit(headers: Headers, body: string): RateLimit {
  const account: RateLimit = { scope: "account" };
  if (OWN_LIMIT_HEADERS.some((name) => headers.has(name))) return account;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return account;
  }
  const metadata = (parsed as { error?: { metadata?: unknown } | null } | null)?.error?.metadata;
  if (typeof metadata !== "object" || metadata === null) return account;
  const { limit_source: source, provider_name: name, provider_code: code } = metadata as Record<string, unknown>;
  const upstream = source === undefined ? isText(name) || isText(code) : isText(source) && source.startsWith("upstream_provider");
  return upstream ? { scope: "model" } : account;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}
