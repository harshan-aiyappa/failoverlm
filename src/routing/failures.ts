/**
 * Error classes: what one failed attempt means for the chain.
 *
 * Every failure here happened before any answer text reached the client, so
 * the chain is still free to try again or try another target. Each class
 * answers three questions:
 * - health: does it say the target is unhealthy (counts against its breaker)?
 * - then: retry this target once, move to the next target, or stop?
 * - coolDownMs: is it our quota (429), so the provider account rests (or only
 *   this model, when the provider says the limit is the model's)?
 */
import type { KnownError, LimitScope } from "../providers/dialect.ts";

/** How a stream can break after a 200 (the parser's verdict). */
export type StreamBreak = "upstream_error_event" | "upstream_ended_early" | "upstream_connection_lost";

export type AttemptFailure =
  /** No connection: refused, DNS, TLS. */
  | { kind: "unreachable" }
  /**
   * The provider answered with an error status. `known`: the dialect read the body and found a case
   * the status alone misreads (Gemini's bad key is a 400); the chain treats it as `known.actsAs`.
   * `limitScope`: what a 429 limits, when the dialect could tell; the whole account when it couldn't.
   */
  | { kind: "status"; status: number; retryAfterMs: number | undefined; known?: KnownError; limitScope?: LimitScope }
  /**
   * No answer text within the limit. cutByDeadline: the limit was shortened by the request's deadline.
   * thinking: the model had been thinking (each thought restarted the limit), then went quiet.
   */
  | { kind: "first_token_timeout"; afterMs: number; cutByDeadline: boolean; thinking?: boolean }
  /** A 200, then the stream broke before any answer text. */
  | { kind: "stream_broke"; how: StreamBreak }
  /** A 200 and a clean end, but no answer text at all. */
  | { kind: "empty_answer" }
  /**
   * A 200 and a clean end with finish reason content_filter and no text: the model refused. Only a
   * failure on a route that opts in (onRefusal "next"); by default the refusal is the answer.
   */
  | { kind: "refused" };

export interface FailureClass {
  /** "failure" counts against the target's breaker; "neutral" says nothing about its health. */
  health: "failure" | "neutral";
  /** retry: once more on this target if time and the retry budget allow. stop: no other target would do better. */
  then: "retry" | "next" | "stop";
  /** Rest this long after a 429. */
  coolDownMs?: number;
  /** What rests: the whole provider account (the key's quota covers every model on it), or only this model. */
  coolDownScope?: LimitScope;
  /** For logs and the error the client gets. */
  code: string;
}

/** Used when a 429 says no usable wait, in its Retry-After header or (Gemini) its body. */
export const DEFAULT_RATE_LIMIT_COOL_DOWN_MS = 30_000;
const MIN_RATE_LIMIT_COOL_DOWN_MS = 1_000;
const MAX_RATE_LIMIT_COOL_DOWN_MS = 600_000;
const TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);

export function classify(failure: AttemptFailure): FailureClass {
  switch (failure.kind) {
    case "unreachable":
      return { health: "failure", then: "next", code: "upstream_unreachable" };
    case "first_token_timeout":
      // A limit cut short by the deadline isn't fair evidence against the target.
      return { health: failure.cutByDeadline ? "neutral" : "failure", then: "next", code: "first_token_timeout" };
    case "stream_broke":
      return { health: "failure", then: "next", code: failure.how };
    case "empty_answer":
      return { health: "failure", then: "next", code: "upstream_empty_answer" };
    case "refused":
      // A refusal says nothing about the target's health.
      return { health: "neutral", then: "next", code: "upstream_refused" };
    case "status":
      return classifyStatus(failure.known?.actsAs ?? failure.status, failure.retryAfterMs, failure.limitScope);
  }
}

function classifyStatus(status: number, retryAfterMs: number | undefined, limitScope: LimitScope = "account"): FailureClass {
  if (status === 429) {
    const coolDownMs = Math.min(MAX_RATE_LIMIT_COOL_DOWN_MS, Math.max(MIN_RATE_LIMIT_COOL_DOWN_MS, retryAfterMs ?? DEFAULT_RATE_LIMIT_COOL_DOWN_MS));
    return { health: "neutral", then: "next", coolDownMs, coolDownScope: limitScope, code: "upstream_rate_limited" };
  }
  // Our request is malformed: every target of the same dialect would refuse it, so trying them only
  // burns quota. A target of another dialect gets a request built differently, so the walk moves on
  // to those (checkpoint 2). (A context-length 400 is the exception, and the fix for that is a
  // capability filter on the route, so a model that's too small is never in the chain.)
  if (status === 400 || status === 422) return { health: "neutral", then: "stop", code: "upstream_rejected_request" };
  if (status === 408) return { health: "failure", then: "next", code: "upstream_status" };
  if (TRANSIENT_STATUSES.has(status)) return { health: "failure", then: "retry", code: "upstream_status" };
  if (status >= 500) return { health: "failure", then: "next", code: "upstream_status" };
  // 401/403 (our key), 404 (our model name) and the rest: our config, not their health.
  return { health: "neutral", then: "next", code: "upstream_status" };
}

/** A few words for the error message that lists every attempt. */
export function describeFailure(failure: AttemptFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "could not be reached";
    case "status":
      return failure.known === undefined ? `HTTP ${failure.status}` : `HTTP ${failure.status} (${failure.known.reason})`;
    case "first_token_timeout":
      return failure.thinking === true ? `thought, then sent nothing for ${failure.afterMs} ms` : `no answer text within ${failure.afterMs} ms`;
    case "stream_broke":
      return {
        upstream_error_event: "reported an error before any text",
        upstream_ended_early: "ended its stream before any text",
        upstream_connection_lost: "dropped the connection before any text",
      }[failure.how];
    case "empty_answer":
      return "finished with an empty answer";
    case "refused":
      return "refused to answer (content filter)";
  }
}
