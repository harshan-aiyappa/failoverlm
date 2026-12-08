/**
 * Builds the upstream call for any OpenAI-compatible provider: OpenRouter,
 * Ollama's /v1 endpoint, and the fake provider all speak this dialect.
 *
 * Plain fetch, no provider SDK: SDKs retry on their own (twice by default for
 * OpenAI's), and retries belong to the gateway's chain (S2), where each one is
 * counted against a deadline.
 */
import { FORWARDED_PARAMETERS } from "../api/chat-request.ts";
import type { ChatRequest } from "../api/chat-request.ts";
import type { Env, ResolvedRoute } from "../config.ts";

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
export function buildUpstreamCall(route: ResolvedRoute, request: ChatRequest, env: Env): UpstreamCall {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  const keyEnv = route.provider.apiKeyEnv;
  if (keyEnv !== undefined) {
    const key = env[keyEnv];
    if (!key) throw new Error(`provider "${route.providerName}" needs ${keyEnv}, which is not set`);
    headers.authorization = `Bearer ${key}`;
  }

  const body: Record<string, unknown> = {
    model: route.model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  for (const name of FORWARDED_PARAMETERS) {
    if (request[name] !== undefined) body[name] = request[name];
  }

  return {
    url: `${route.provider.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    headers,
    body: JSON.stringify(body),
  };
}
