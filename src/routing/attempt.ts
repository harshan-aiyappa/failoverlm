/**
 * One attempt at one target, up to its first piece of answer text.
 *
 * Either the target starts answering within the first-token limit, and the
 * open stream is handed back for the chat handler to pass on, or the attempt
 * fails with a reason the chain can act on. Nothing is written to the client
 * here, which is what makes trying another target possible.
 *
 * Keep-alive comments (OpenRouter sends ": OPENROUTER PROCESSING" while a
 * model warms up) don't stop the first-token timer: only answer text does.
 *
 * The timer is also the only reliable end to a dead connection. In testing
 * (Node 24.14.1), fetch resolved a 200 and then never reported a TCP reset
 * that arrived together with the headers on a reused connection: the read
 * just waited, until the first-token timer cut it off and the chain moved on.
 */
import type { ChatRequest } from "../api/chat-request.ts";
import type { Env, ResolvedTarget } from "../config.ts";
import { buildUpstreamCall } from "../providers/openai-compatible.ts";
import { createStreamParser } from "../stream/sse-parser.ts";
import type { StreamEvent, StreamParser } from "../stream/sse-parser.ts";
import type { AttemptFailure } from "./failures.ts";
import { parseRetryAfterMs } from "./retry.ts";

/** Why an upstream call was cut off by the gateway. */
export type CutReason = "first_token_timeout" | "token_gap_timeout" | "deadline" | "finished";

/** An attempt that produced answer text: the rest of the stream is the caller's to read. */
export interface OpenStream {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  parser: StreamParser;
  /** Events already parsed, the first answer text among them. */
  first: StreamEvent[];
  /** Cut the upstream call off; the pending read then fails. The first reason given sticks. */
  cut(reason: CutReason): void;
  /** Why the call was cut off, if it was. */
  cutReason(): CutReason | undefined;
}

export type AttemptStart =
  | { status: "answering"; stream: OpenStream }
  | { status: "failed"; failure: AttemptFailure }
  /** responded: the provider had already sent its 200 when the client left. */
  | { status: "client_closed"; responded: boolean };

export interface AttemptOptions {
  target: ResolvedTarget;
  request: ChatRequest;
  env: Env;
  fetch: typeof fetch;
  /** Aborts when the client disconnects. */
  clientSignal: AbortSignal;
  /** The smaller of the provider's first-token limit and the time left before the deadline. */
  firstTokenLimitMs: number;
  /** True when the deadline, not the provider's limit, set firstTokenLimitMs. */
  cutByDeadline: boolean;
}

export async function startAttempt(options: AttemptOptions): Promise<AttemptStart> {
  const { target, request, env, clientSignal, firstTokenLimitMs, cutByDeadline } = options;
  const controller = new AbortController();
  let reason: CutReason | undefined;
  const cut = (why: CutReason) => {
    reason ??= why;
    controller.abort();
  };
  const timer = setTimeout(() => cut("first_token_timeout"), firstTokenLimitMs);
  const end = (result: AttemptStart): AttemptStart => {
    clearTimeout(timer);
    cut("finished"); // releases the connection
    return result;
  };
  const failed = (failure: AttemptFailure) => end({ status: "failed", failure });
  const timedOut = () => failed({ kind: "first_token_timeout", afterMs: firstTokenLimitMs, cutByDeadline });

  const call = buildUpstreamCall(target, request, env);
  let response: Response;
  try {
    response = await options.fetch(call.url, {
      method: "POST",
      headers: call.headers,
      body: call.body,
      // Never follow a redirect: a provider mustn't be able to send the gateway, and its key, elsewhere (ADR 0006).
      redirect: "error",
      signal: AbortSignal.any([clientSignal, controller.signal]),
    });
  } catch {
    if (clientSignal.aborted) return end({ status: "client_closed", responded: false });
    if (reason === "first_token_timeout") return timedOut();
    return failed({ kind: "unreachable" });
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return failed({ kind: "status", status: response.status, retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")) });
  }
  if (response.body === null) return failed({ kind: "stream_broke", how: "upstream_ended_early" });

  const reader = response.body.getReader();
  const parser = createStreamParser();
  const first: StreamEvent[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const events = parser.push(value);
      first.push(...events);
      if (events.some((event) => event.type === "error")) return failed({ kind: "stream_broke", how: "upstream_error_event" });
      if (events.some((event) => event.type === "delta")) {
        clearTimeout(timer);
        return { status: "answering", stream: { reader, parser, first, cut, cutReason: () => reason } };
      }
    }
  } catch {
    if (clientSignal.aborted) return end({ status: "client_closed", responded: true });
    if (reason === "first_token_timeout") return timedOut();
    return failed({ kind: "stream_broke", how: "upstream_connection_lost" });
  }

  // The body ended without any answer text.
  return failed(parser.end().endedCleanly ? { kind: "empty_answer" } : { kind: "stream_broke", how: "upstream_ended_early" });
}
