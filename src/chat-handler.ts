/**
 * One chat request, end to end: walk the route's chain until a target starts
 * answering, pass the answer back in the client's chosen form, settle usage,
 * and log one trace line (plus one line per attempt).
 *
 * The rules that shape it:
 * - Nothing is sent to the client until the first answer text exists, so any
 *   failure before that point can still go to the next target, and if every
 *   target fails, the client gets a plain HTTP error listing what was tried.
 * - One deadline per request. Every attempt gets the smaller of its provider's
 *   first-token limit and the time left; the answer must also finish in time.
 * - Only the gateway retries: one retry of the same target, for a transient
 *   5xx, with full-jitter backoff, if the deadline and the retry budget allow.
 * - Every call a breaker lets through is reported back to it.
 * - A stream is a success only if the parser says it ended cleanly. The finish
 *   chunk is held back until then.
 *
 * Not here yet: continuing a stream that breaks after the first token (S3).
 * Until then, a break after the first token ends the answer with an error.
 */
import type { ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChatContext, ChatHandler } from "./api/server.ts";
import { sendError } from "./api/server.ts";
import type { Env, ResolvedTarget } from "./config.ts";
import type { LogFields } from "./log.ts";
import { startAttempt } from "./routing/attempt.ts";
import type { OpenStream } from "./routing/attempt.ts";
import type { CircuitBreaker } from "./routing/circuit-breaker.ts";
import { classify, describeFailure } from "./routing/failures.ts";
import type { AttemptFailure, StreamBreak } from "./routing/failures.ts";
import { createHealth } from "./routing/health.ts";
import type { Health } from "./routing/health.ts";
import { createRetryBudget, fullJitterMs } from "./routing/retry.ts";
import type { RetryBudget } from "./routing/retry.ts";
import { createSseEncoder } from "./stream/sse-encoder.ts";
import type { StreamEvent } from "./stream/sse-parser.ts";
import type { Usage } from "./usage.ts";
import { settleUsage } from "./usage.ts";

export interface ChatHandlerOptions {
  /** Where provider keys are read from (each provider names its variable). */
  env: Env;
  /** For tests. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Breakers and rate-limit rests, shared by every request this handler serves. */
  health?: Health;
  /** Shared by every request this handler serves. Default: retries ≤ ~10% of requests. */
  retryBudget?: RetryBudget;
  /** The randomness behind retry backoff. Default Math.random. */
  random?: () => number;
}

/** Ways an answer can break after its first text reached the client. */
type AnswerBreak = StreamBreak | "upstream_stalled" | "deadline_exceeded";

/** How a request ended, as logged. */
export type Outcome =
  | "ok"
  | "client_closed"
  | AnswerBreak
  | "upstream_unreachable"
  | "upstream_rate_limited"
  | "upstream_rejected_request"
  | "upstream_status"
  | "first_token_timeout"
  | "upstream_empty_answer"
  | "no_target_available";

/** Backoff before the one retry of a transient 5xx: random(0, min(cap, base × 2^0)). */
const RETRY_BASE_MS = 250;
const RETRY_CAP_MS = 2_000;
/** A Retry-After longer than this means: don't wait, try the next target. */
const MAX_RETRY_WAIT_MS = 2_000;
/** Don't start an attempt with less time than this left before the deadline. */
const MIN_USEFUL_MS = 500;

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
};

/** One line of the "what was tried" list. */
type Tried =
  | { target: ResolvedTarget; failure: AttemptFailure; code: string; retried: boolean }
  | { target: ResolvedTarget; skipped: "circuit_open" }
  | { target: ResolvedTarget; skipped: "rate_limited"; until: number };

export function createChatHandler(options: ChatHandlerOptions): ChatHandler {
  const { env, fetch: send = fetch, random = Math.random } = options;
  const health = options.health ?? createHealth();
  const budget = options.retryBudget ?? createRetryBudget();

  return async (context) => {
    const { request, route, res, signal } = context;
    const started = performance.now();
    const deadline = started + route.deadlineMs;
    const elapsed = () => Math.round(performance.now() - started);
    const stream = request.stream === true;
    let attempts = 0;
    const tried: Tried[] = [];
    budget.onRequest();

    const trace = (outcome: Outcome, target: ResolvedTarget | undefined, fields: LogFields = {}) =>
      context.log("chat", {
        requestId: context.requestId,
        route: route.name,
        provider: target?.providerName,
        model: target?.model,
        stream,
        outcome,
        totalMs: elapsed(),
        attempts,
        ...fields,
      });
    const logAttempt = (target: ResolvedTarget, result: string, fields: LogFields = {}) =>
      context.log("attempt", {
        requestId: context.requestId,
        route: route.name,
        provider: target.providerName,
        model: target.model,
        result,
        ...fields,
      });
    /** Reports a call the breaker let through. Neutral results are only reported for a probe, which must be resolved. */
    const report = (target: ResolvedTarget, breaker: CircuitBreaker, probe: boolean, result: "success" | "failure" | "neutral", probeVerdict: "success" | "failure") => {
      const outcome = result !== "neutral" ? result : probe ? probeVerdict : undefined;
      if (outcome === undefined) return;
      const now = performance.now();
      const before = breaker.state(now);
      breaker.record(now, outcome);
      const after = breaker.state(now);
      if (after !== before) context.log("breaker", { provider: target.providerName, model: target.model, from: before, to: after });
    };

    let deadlineHit = false;
    chain: for (const [index, target] of route.targets.entries()) {
      const restingUntil = health.restingUntil(target.providerName, performance.now());
      if (restingUntil !== undefined) {
        tried.push({ target, skipped: "rate_limited", until: restingUntil });
        logAttempt(target, "skipped_rate_limited");
        continue;
      }
      const breaker = health.breaker(target);

      for (let retry = 0; ; retry++) {
        const left = deadline - performance.now();
        if (left < MIN_USEFUL_MS) {
          deadlineHit = true;
          break chain;
        }
        const probe = breaker.state(performance.now()) === "half_open";
        if (!breaker.allow(performance.now())) {
          if (retry === 0) {
            tried.push({ target, skipped: "circuit_open" });
            logAttempt(target, "skipped_circuit_open");
          }
          break;
        }

        attempts += 1;
        const limit = Math.min(target.provider.firstTokenTimeoutMs, Math.floor(left));
        const attemptStarted = performance.now();
        const start = await startAttempt({
          target,
          request,
          env,
          fetch: send,
          clientSignal: signal,
          firstTokenLimitMs: limit,
          cutByDeadline: limit < target.provider.firstTokenTimeoutMs,
        });
        const attemptMs = Math.round(performance.now() - attemptStarted);

        if (start.status === "client_closed") {
          report(target, breaker, probe, "neutral", start.responded ? "success" : "failure");
          logAttempt(target, "client_closed", { ms: attemptMs, probe });
          return trace("client_closed", target);
        }
        if (start.status === "answering") {
          logAttempt(target, "answering", { ms: attemptMs, probe });
          return answer(context, {
            target,
            stream: start.stream,
            deadline,
            elapsed,
            fallback: index > 0,
            reportResult: (result, probeVerdict) => report(target, breaker, probe, result, probeVerdict),
            trace: (outcome, fields) => trace(outcome, target, fields),
          });
        }

        const { failure } = start;
        const failureClass = classify(failure);
        report(target, breaker, probe, failureClass.health, failure.kind === "status" ? "success" : "failure");
        if (failureClass.coolDownMs !== undefined) health.coolDown(target.providerName, performance.now() + failureClass.coolDownMs);
        logAttempt(target, failureClass.code, {
          ms: attemptMs,
          probe,
          upstreamStatus: failure.kind === "status" ? failure.status : undefined,
        });
        const entry: Tried = { target, failure, code: failureClass.code, retried: retry > 0 };
        tried.push(entry);

        if (failureClass.then === "stop") break chain;
        if (failureClass.then === "retry" && retry === 0) {
          const retryAfterMs = failure.kind === "status" ? (failure.retryAfterMs ?? 0) : 0;
          const wait = Math.max(fullJitterMs(0, RETRY_BASE_MS, RETRY_CAP_MS, random), retryAfterMs);
          const timeAllows = wait <= MAX_RETRY_WAIT_MS && performance.now() + wait + MIN_USEFUL_MS <= deadline;
          if (timeAllows && budget.tryRetry()) {
            try {
              await sleep(wait, undefined, { signal });
            } catch {
              return trace("client_closed", target);
            }
            continue;
          }
        }
        break;
      }
    }

    if (signal.aborted) return trace("client_closed", tried.at(-1)?.target);
    const error = chainError(tried, attempts, deadlineHit, performance.now());
    if (error.retryAfterSeconds !== undefined) res.setHeader("retry-after", String(error.retryAfterSeconds));
    const last = [...tried].reverse().find((entry) => "failure" in entry);
    trace(error.code, tried.at(-1)?.target, {
      upstreamStatus: last !== undefined && "failure" in last && last.failure.kind === "status" ? last.failure.status : undefined,
    });
    sendError(res, error.status, error.type, error.message, undefined, error.code);
  };
}

interface ChainError {
  status: number;
  type: string;
  code: Outcome;
  message: string;
  retryAfterSeconds?: number;
}

/** The honest error when no target answered: why, and everything that was tried. */
function chainError(tried: Tried[], attempts: number, stoppedByDeadline: boolean, now: number): ChainError {
  // The deadline also counts if it cut the last attempts short, not only if it stopped the next one starting.
  const deadlineHit =
    stoppedByDeadline || tried.some((entry) => "failure" in entry && entry.failure.kind === "first_token_timeout" && entry.failure.cutByDeadline);
  const list = tried
    .map((entry) => {
      const name = `${entry.target.providerName}/${entry.target.model}`;
      if ("skipped" in entry) return `${name} skipped (${entry.skipped === "circuit_open" ? "circuit open" : "provider rate-limited"})`;
      return `${name} ${describeFailure(entry.failure)}${entry.retried ? " (retry)" : ""}`;
    })
    .join("; ");
  const last = tried.at(-1);

  if (last !== undefined && "failure" in last && last.code === "upstream_rejected_request") {
    return {
      status: 400,
      type: "invalid_request_error",
      code: "upstream_rejected_request",
      message: `the provider rejected the request, so no other target was tried: ${list}`,
    };
  }
  const rateLimited = (entry: Tried) =>
    ("skipped" in entry && entry.skipped === "rate_limited") || ("failure" in entry && entry.code === "upstream_rate_limited");
  if (tried.length > 0 && tried.every(rateLimited)) {
    return {
      status: 429,
      type: "rate_limit_error",
      code: "upstream_rate_limited",
      message: `every target is rate-limited; retry later: ${list}`,
      retryAfterSeconds: soonestRetrySeconds(tried, now),
    };
  }
  if (attempts === 0 && !deadlineHit) {
    return {
      status: 503,
      type: "server_error",
      code: "no_target_available",
      message: `no target is available right now: ${list}`,
      retryAfterSeconds: soonestRetrySeconds(tried, now),
    };
  }
  if (deadlineHit) {
    return { status: 504, type: "server_error", code: "deadline_exceeded", message: `the route's deadline passed before any target answered: ${list}` };
  }
  const lastFailure = [...tried].reverse().find((entry) => "failure" in entry);
  const code = (lastFailure !== undefined && "failure" in lastFailure ? lastFailure.code : "upstream_status") as Outcome;
  return { status: 502, type: "upstream_error", code, message: `no target could answer: ${list}` };
}

function soonestRetrySeconds(tried: Tried[], now: number): number | undefined {
  const untils = tried.flatMap((entry) => ("skipped" in entry && entry.skipped === "rate_limited" ? [entry.until] : []));
  const rests = tried.flatMap((entry) =>
    "failure" in entry && entry.code === "upstream_rate_limited" && entry.failure.kind === "status"
      ? [now + Math.max(1_000, entry.failure.retryAfterMs ?? 0)]
      : [],
  );
  const all = [...untils, ...rests];
  if (all.length === 0) return undefined;
  return Math.max(1, Math.ceil((Math.min(...all) - now) / 1000));
}

interface AnswerOptions {
  target: ResolvedTarget;
  stream: OpenStream;
  deadline: number;
  elapsed: () => number;
  /** Answered by a target other than the route's first. */
  fallback: boolean;
  reportResult: (result: "success" | "failure" | "neutral", probeVerdict: "success" | "failure") => void;
  trace: (outcome: Outcome, fields?: LogFields) => void;
}

/** Passes an answer that has started on to the client, guarded by the token-gap timer and the deadline. */
async function answer(context: ChatContext, options: AnswerOptions): Promise<void> {
  const { request, res, signal } = context;
  const { target, stream: upstream, trace } = options;
  const streaming = request.stream === true;
  const encoder = createSseEncoder({ id: `chatcmpl-${context.requestId}`, model: target.model, created: Math.floor(Date.now() / 1000) });
  const ttftMs = options.elapsed();
  let text = "";
  let finishReason: string | undefined;
  let reported: { inputTokens: number; outputTokens: number } | undefined;
  let upstreamError = false;
  let connectionLost = false;

  const write = (chunk: string) => {
    if (res.destroyed) return;
    if (!res.headersSent) res.writeHead(200, SSE_HEADERS);
    res.write(chunk);
  };
  const gapTimer = setTimeout(() => upstream.cut("token_gap_timeout"), target.provider.tokenGapTimeoutMs);
  const deadlineTimer = setTimeout(() => upstream.cut("deadline"), Math.max(0, options.deadline - performance.now()));
  const handle = (event: StreamEvent) => {
    switch (event.type) {
      case "delta":
        gapTimer.refresh();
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
  };

  try {
    upstream.first.forEach(handle);
    for (;;) {
      const { value, done } = await upstream.reader.read();
      if (done) break;
      upstream.parser.push(value).forEach(handle);
    }
  } catch {
    if (!signal.aborted) connectionLost = true;
  } finally {
    clearTimeout(gapTimer);
    clearTimeout(deadlineTimer);
  }

  const usage = settleUsage(reported, request.messages, text);
  const fields = {
    ttftMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    usageEstimated: usage.estimated,
    fallback: options.fallback,
  };
  if (signal.aborted) {
    upstream.cut("finished");
    options.reportResult("neutral", "success");
    return trace("client_closed", fields);
  }

  const { endedCleanly } = upstream.parser.end();
  if (!endedCleanly || finishReason === undefined) {
    const cut = upstream.cutReason();
    const outcome: AnswerBreak =
      cut === "token_gap_timeout"
        ? "upstream_stalled"
        : cut === "deadline"
          ? "deadline_exceeded"
          : upstreamError
            ? "upstream_error_event"
            : connectionLost
              ? "upstream_connection_lost"
              : "upstream_ended_early";
    // Running out of the caller's time isn't the target's fault; everything else is.
    options.reportResult(outcome === "deadline_exceeded" ? "neutral" : "failure", "success");
    trace(outcome, fields);
    const message = FAILURE_MESSAGES[outcome];
    if (streaming && res.headersSent) {
      // Part of the answer is already with the client: end with an error chunk and no [DONE].
      res.end(encoder.error(message));
      return;
    }
    if (outcome === "deadline_exceeded") return sendError(res, 504, "server_error", message, undefined, outcome);
    return sendError(res, 502, "upstream_error", message, undefined, outcome);
  }

  options.reportResult("success", "success");
  trace("ok", { ...fields, finishReason });
  if (streaming) {
    write(encoder.finish(finishReason));
    if (request.stream_options?.include_usage === true) write(encoder.usage(usage));
    res.end(encoder.done());
    return;
  }
  sendCompletion(res, { id: `chatcmpl-${context.requestId}`, model: target.model, text, finishReason, usage });
}

const FAILURE_MESSAGES: Record<AnswerBreak, string> = {
  upstream_error_event: "the provider reported an error part way through the answer",
  upstream_ended_early: "the provider's stream ended before the answer finished",
  upstream_connection_lost: "the connection to the provider was lost part way through the answer",
  upstream_stalled: "the provider stopped sending text part way through the answer",
  deadline_exceeded: "the route's deadline passed before the answer finished",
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
