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
 * Thinking restarts it (checkpoint 2): a model that is still sending thoughts
 * is alive, so the limit becomes the longest silence, never past the deadline.
 *
 * A stream that ends cleanly with content_filter and no text is a refusal,
 * handed back as `refused` for the chain to decide (checkpoint 2).
 *
 * An error status is read by the status, unless the dialect knows the body:
 * Gemini sends a bad key as 400, which would otherwise stop the chain. A 429's
 * body can say whose limit was hit and how long to wait; it gets a short time of
 * its own to arrive, so a provider that stalls there can't hold up the next target.
 *
 * The timer is also the only reliable end to a dead connection. In testing
 * (Node 24.14.1), fetch resolved a 200 and then never reported a TCP reset
 * that arrived together with the headers on a reused connection: the read
 * just waited, until the first-token timer cut it off and the chain moved on.
 */
import type { ChatRequest } from "../api/chat-request.ts";
import type { Env, ResolvedTarget } from "../config.ts";
import { dialectOf } from "../providers/dialect.ts";
import type { StreamEvent, StreamParser } from "../stream/sse-parser.ts";
import type { AttemptFailure } from "./failures.ts";
import { longerWaitMs, parseRetryAfterMs } from "./retry.ts";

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
  /** A clean end with finish reason content_filter and no text; the stream holds its finish and usage. */
  | { status: "refused"; stream: OpenStream }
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
  /** The provider's first-token limit: the longest wait for answer text, restarted by each thought. */
  firstTokenTimeoutMs: number;
  /** The request's deadline, on the performance.now() clock: no limit runs past it. */
  deadlineAt: number;
}

/** The most of an error body read to look for a case the dialect knows. */
const MAX_ERROR_BODY_BYTES = 16_384;
/** The longest wait for a 429's body. Past it, the headers alone decide. */
const MAX_RATE_LIMIT_BODY_MS = 1_000;

export async function startAttempt(options: AttemptOptions): Promise<AttemptStart> {
  const { target, request, env, clientSignal, firstTokenTimeoutMs, deadlineAt } = options;
  const controller = new AbortController();
  let reason: CutReason | undefined;
  const cut = (why: CutReason) => {
    reason ??= why;
    controller.abort();
  };
  /** The limit now running, and whether the deadline shortened it. */
  let limitMs = 0;
  let cutByDeadline = false;
  let thinking = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    clearTimeout(timer);
    const left = Math.max(0, Math.floor(deadlineAt - performance.now()));
    limitMs = Math.min(firstTokenTimeoutMs, left);
    cutByDeadline = limitMs < firstTokenTimeoutMs;
    timer = setTimeout(() => cut("first_token_timeout"), limitMs);
  };
  arm();
  const end = (result: AttemptStart): AttemptStart => {
    clearTimeout(timer);
    cut("finished"); // releases the connection
    return result;
  };
  const failed = (failure: AttemptFailure) => end({ status: "failed", failure });
  const timedOut = () => failed({ kind: "first_token_timeout", afterMs: limitMs, cutByDeadline, ...(thinking ? { thinking } : {}) });

  const dialect = dialectOf(target.provider);
  const call = dialect.buildCall(target, request, env);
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
    const headerWaitMs = parseRetryAfterMs(response.headers.get("retry-after"));
    const rateLimited = response.status === 429 && dialect.readRateLimit !== undefined;
    const body =
      rateLimited || dialect.readError !== undefined
        ? await readSome(response, MAX_ERROR_BODY_BYTES, rateLimited ? MAX_RATE_LIMIT_BODY_MS : undefined)
        : undefined;
    if (body === undefined) await response.body?.cancel().catch(() => undefined);
    if (clientSignal.aborted) return end({ status: "client_closed", responded: false });
    const known = body === undefined ? undefined : dialect.readError?.(response.status, body);
    const limit = rateLimited ? dialect.readRateLimit?.(response.headers, body ?? "") : undefined;
    return failed({
      kind: "status",
      status: response.status,
      retryAfterMs: longerWaitMs(headerWaitMs, limit?.retryAfterMs),
      ...(known !== undefined ? { known } : {}),
      ...(limit !== undefined ? { limitScope: limit.scope } : {}),
    });
  }
  if (response.body === null) return failed({ kind: "stream_broke", how: "upstream_ended_early" });

  const reader = response.body.getReader();
  const parser = dialect.createParser();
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
      if (events.some((event) => event.type === "thinking")) {
        thinking = true;
        arm(); // alive: the wait starts again, the deadline still caps it
      }
    }
  } catch {
    if (clientSignal.aborted) return end({ status: "client_closed", responded: true });
    if (reason === "first_token_timeout") return timedOut();
    return failed({ kind: "stream_broke", how: "upstream_connection_lost" });
  }

  // The body ended without any answer text.
  if (!parser.end().endedCleanly) return failed({ kind: "stream_broke", how: "upstream_ended_early" });
  if (first.some((event) => event.type === "finish" && event.reason === "content_filter")) {
    clearTimeout(timer);
    return { status: "refused", stream: { reader, parser, first, cut, cutReason: () => reason } };
  }
  return failed({ kind: "empty_answer" });
}

/**
 * Up to `limit` bytes of a body as text, then the rest is dropped. Undefined if it can't be read.
 * With `withinMs`, whatever has arrived by then.
 */
async function readSome(response: Response, limit: number, withinMs?: number): Promise<string | undefined> {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  // Cancelling ends the pending read as if the body had finished.
  const timer = withinMs === undefined ? undefined : setTimeout(() => void reader.cancel().catch(() => undefined), withinMs);
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.length;
    }
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
  return new TextDecoder().decode(Buffer.concat(parts).subarray(0, limit));
}
