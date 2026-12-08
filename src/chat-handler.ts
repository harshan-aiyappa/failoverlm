/**
 * One chat request, end to end: call the route's provider (always streaming),
 * parse its stream, write the answer back in the client's chosen form, settle
 * usage, and log one trace line.
 *
 * Two rules shape it:
 * - Nothing is sent to the client until the first answer text exists. A failure
 *   before that point is still a plain HTTP error the client can retry, and it
 *   is where S2's chain will try the next provider.
 * - A stream is a success only if the parser says it ended cleanly. The finish
 *   chunk is held back until then, so a client never sees "finished" followed
 *   by an error.
 *
 * Not here yet: timers and retries (S2), continuing a broken stream (S3).
 */
import type { ServerResponse } from "node:http";
import type { ChatHandler } from "./api/server.ts";
import { sendError } from "./api/server.ts";
import type { Env } from "./config.ts";
import type { LogFields } from "./log.ts";
import { buildUpstreamCall } from "./providers/openai-compatible.ts";
import { createSseEncoder } from "./stream/sse-encoder.ts";
import { createStreamParser } from "./stream/sse-parser.ts";
import type { Usage } from "./usage.ts";
import { settleUsage } from "./usage.ts";

export interface ChatHandlerOptions {
  /** Where provider keys are read from (each provider names its variable). */
  env: Env;
  /** For tests. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** Ways a stream can break after the provider answered 200. */
type StreamFailure = "upstream_error_event" | "upstream_ended_early" | "upstream_connection_lost";

/** How a request ended, as logged. */
export type Outcome =
  | "ok"
  | "client_closed"
  | "upstream_unreachable"
  | "upstream_rate_limited"
  | "upstream_status"
  | StreamFailure;

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
};

export function createChatHandler({ env, fetch: send = fetch }: ChatHandlerOptions): ChatHandler {
  return async (context) => {
    const { request, route, res, signal } = context;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const trace = (outcome: Outcome, fields: LogFields = {}) =>
      context.log("chat", {
        requestId: context.requestId,
        route: route.name,
        provider: route.providerName,
        model: route.model,
        stream: request.stream === true,
        outcome,
        totalMs: elapsed(),
        ...fields,
      });

    const call = buildUpstreamCall(route, request, env);
    let upstream: Response;
    try {
      upstream = await send(call.url, { method: "POST", headers: call.headers, body: call.body, signal });
    } catch {
      if (signal.aborted) return trace("client_closed");
      trace("upstream_unreachable");
      return sendError(res, 502, "upstream_error", `provider "${route.providerName}" could not be reached`, undefined, "upstream_unreachable");
    }

    if (!upstream.ok || upstream.body === null) {
      await upstream.body?.cancel().catch(() => undefined);
      if (upstream.status === 429) {
        const retryAfter = upstream.headers.get("retry-after");
        if (retryAfter !== null && /^\d{1,6}$/.test(retryAfter)) res.setHeader("retry-after", retryAfter);
        trace("upstream_rate_limited", { upstreamStatus: 429 });
        return sendError(res, 429, "rate_limit_error", `provider "${route.providerName}" is rate-limiting this route; retry later`, undefined, "upstream_rate_limited");
      }
      trace("upstream_status", { upstreamStatus: upstream.status });
      return sendError(res, 502, "upstream_error", `provider "${route.providerName}" answered HTTP ${upstream.status}`, undefined, "upstream_status");
    }

    // Read the whole stream through the parser.
    const parser = createStreamParser();
    const encoder = createSseEncoder({ id: `chatcmpl-${context.requestId}`, model: route.model, created: Math.floor(Date.now() / 1000) });
    const streaming = request.stream === true;
    let text = "";
    let finishReason: string | undefined;
    let reported: { inputTokens: number; outputTokens: number } | undefined;
    let upstreamError = false;
    let connectionLost = false;
    let ttftMs: number | undefined;

    const write = (chunk: string) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, SSE_HEADERS);
      res.write(chunk);
    };

    const reader = upstream.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const event of parser.push(value)) {
          switch (event.type) {
            case "delta":
              ttftMs ??= elapsed();
              text += event.text;
              if (streaming) write(encoder.delta(event.text));
              break;
            case "finish":
              finishReason = event.reason;
              break;
            case "usage":
              reported = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
              break;
            case "error":
              upstreamError = true;
              break;
          }
        }
      }
    } catch {
      if (signal.aborted) return trace("client_closed", { ttftMs });
      connectionLost = true;
    }

    if (signal.aborted) return trace("client_closed", { ttftMs });
    const { endedCleanly } = parser.end();
    const usage = settleUsage(reported, request.messages, text);
    const usageFields = {
      ttftMs,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      usageEstimated: usage.estimated,
    };

    if (!endedCleanly || finishReason === undefined) {
      const outcome: StreamFailure = upstreamError ? "upstream_error_event" : connectionLost ? "upstream_connection_lost" : "upstream_ended_early";
      trace(outcome, usageFields);
      const message = FAILURE_MESSAGES[outcome];
      if (streaming && res.headersSent) {
        // Part of the answer is already with the client: end with an error chunk and no [DONE].
        res.end(encoder.error(message));
        return;
      }
      return sendError(res, 502, "upstream_error", message, undefined, outcome);
    }

    trace("ok", { ...usageFields, finishReason });
    if (streaming) {
      write(encoder.finish(finishReason));
      if (request.stream_options?.include_usage === true) write(encoder.usage(usage));
      res.end(encoder.done());
      return;
    }
    sendCompletion(res, { id: `chatcmpl-${context.requestId}`, model: route.model, text, finishReason, usage });
  };
}

const FAILURE_MESSAGES: Record<StreamFailure, string> = {
  upstream_error_event: "the provider reported an error part way through the answer",
  upstream_ended_early: "the provider's stream ended before the answer finished",
  upstream_connection_lost: "the connection to the provider was lost part way through the answer",
};

/** The single JSON reply for a client that didn't ask to stream. */
function sendCompletion(
  res: ServerResponse,
  answer: { id: string; model: string; text: string; finishReason: string; usage: Usage },
): void {
  const { usage } = answer;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: answer.id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: answer.model,
      choices: [{ index: 0, message: { role: "assistant", content: answer.text }, finish_reason: answer.finishReason }],
      usage: {
        prompt_tokens: usage.inputTokens,
        completion_tokens: usage.outputTokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
        ...(usage.estimated ? { estimated: true } : {}),
      },
    }),
  );
}

