/**
 * Error classes: what one failed attempt means for the chain.
 *
 * Every failure here happened before any answer text reached the client, so
 * the chain is still free to try again or try another target. Each class
 * answers three questions:
 * - health: does it say the target is unhealthy (counts against its breaker)?
 * - then: retry this target once, move to the next target, or stop?
 * - coolDownMs: is it our quota (429), so the whole provider account rests?
 */

/** How a stream can break after a 200 (the parser's verdict). */
export type StreamBreak = "upstream_error_event" | "upstream_ended_early" | "upstream_connection_lost";

export type AttemptFailure =
  /** No connection: refused, DNS, TLS. */
  | { kind: "unreachable" }
  /** The provider answered with an error status. */
  | { kind: "status"; status: number; retryAfterMs: number | undefined }
  /** No answer text within the limit. cutByDeadline: the limit was shortened by the request's deadline. */
  | { kind: "first_token_timeout"; afterMs: number; cutByDeadline: boolean }
  /** A 200, then the stream broke before any answer text. */
  | { kind: "stream_broke"; how: StreamBreak }
  /** A 200 and a clean end, but no answer text at all. */
  | { kind: "empty_answer" };

export interface FailureClass {
  /** "failure" counts against the target's breaker; "neutral" says nothing about its health. */
  health: "failure" | "neutral";
  /** retry: once more on this target if time and the retry budget allow. stop: no other target would do better. */
  then: "retry" | "next" | "stop";
  /** Rest the whole provider account this long (a 429 is our quota, shared by every model on the key). */
  coolDownMs?: number;
  /** For logs and the error the client gets. */
  code: string;
}

/** Used when a 429 carries no Retry-After. */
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
    case "status":
      return classifyStatus(failure.status, failure.retryAfterMs);
  }
}

function classifyStatus(status: number, retryAfterMs: number | undefined): FailureClass {
  if (status === 429) {
    const coolDownMs = Math.min(MAX_RATE_LIMIT_COOL_DOWN_MS, Math.max(MIN_RATE_LIMIT_COOL_DOWN_MS, retryAfterMs ?? DEFAULT_RATE_LIMIT_COOL_DOWN_MS));
    return { health: "neutral", then: "next", coolDownMs, code: "upstream_rate_limited" };
  }
  // Our request is malformed: every target would refuse it, so trying them only burns quota.
  // (A context-length 400 is the exception, and the fix for that is a capability filter on the
  // route, so a model that's too small is never in the chain.)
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
      return `HTTP ${failure.status}`;
    case "first_token_timeout":
      return `no answer text within ${failure.afterMs} ms`;
    case "stream_broke":
      return {
        upstream_error_event: "reported an error before any text",
        upstream_ended_early: "ended its stream before any text",
        upstream_connection_lost: "dropped the connection before any text",
      }[failure.how];
    case "empty_answer":
      return "finished with an empty answer";
  }
}
