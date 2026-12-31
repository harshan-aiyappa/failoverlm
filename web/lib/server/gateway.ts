import "server-only";
import { randomUUID } from "node:crypto";
import type { PlaygroundRequest, SourceStatus } from "@/lib/contracts";
import { hostOf } from "./env";
import { fetchWithin } from "./http";

/** GET /health on the gateway: its only read endpoint in v1. */
export async function gatewayHealth(baseUrl: string): Promise<SourceStatus> {
  const started = performance.now();
  try {
    const response = await fetchWithin(`${baseUrl}/health`, { timeoutMs: 2_000 });
    const latencyMs = Math.round(performance.now() - started);
    const body = (await response.json().catch(() => null)) as { status?: unknown } | null;
    const healthy = response.ok && body?.status === "ok";
    return {
      configured: true,
      reachable: healthy,
      target: hostOf(baseUrl),
      latencyMs,
      detail: healthy ? "GET /health answered ok" : `GET /health answered ${response.status}`,
    };
  } catch (error) {
    return { configured: true, reachable: false, target: hostOf(baseUrl), latencyMs: null, detail: networkReason(error) };
  }
}

export interface ChatForward {
  request: PlaygroundRequest;
  /** The caller's own key, typed into the playground: forwarded, never stored or logged. */
  authorization: string | null;
  signal: AbortSignal;
}

/**
 * Sends one playground message to POST /v1/chat/completions and returns the gateway's response as
 * it is (status, stream, request id). Only the fields the playground sets are sent: no other
 * header or body field from the browser reaches the gateway.
 */
export async function forwardChat(baseUrl: string, { request, authorization, signal }: ChatForward): Promise<Response> {
  const messages = [
    ...(request.system ? [{ role: "system", content: request.system }] : []),
    { role: "user", content: request.prompt },
  ];
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": `console-${randomUUID()}`,
  };
  if (authorization !== null) headers.authorization = authorization;
  if (request.tenant) headers["x-failoverlm-tenant"] = request.tenant;
  if (request.feature) headers["x-failoverlm-feature"] = request.feature;
  return fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: request.route,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: request.maxTokens,
    }),
    cache: "no-store",
    signal,
  });
}

export function networkReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "no answer in time";
    const cause = (error as { cause?: { code?: string } }).cause;
    if (cause?.code === "ECONNREFUSED") return "connection refused (is it running?)";
    if (cause?.code === "ENOTFOUND") return "host not found";
  }
  return "not reachable";
}
