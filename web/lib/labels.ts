/**
 * Short, plain names for the gateway's machine values (outcomes, attempt results, failover reasons and
 * methods), for chart lines, bars and legends. The raw value stays in each chart's table view, so a
 * number on screen can still be matched against the gateway's logs.
 *
 * The words follow one set of terms: a request is what a caller sent; an attempt is one try at one
 * target; a failover is mid-answer (the next target carries the same answer on); a fallback is when
 * the first target failed before any words.
 */

/** How an attempt or a request ended (src/chat-handler.ts Outcome, the attempt results, the API refusals). */
const OUTCOME: Record<string, string> = {
  ok: "answered",
  client_closed: "caller left",
  // The caller left before any of its answer arrived (src/telemetry.ts sli): bad, unlike client_closed.
  abandoned: "gave up waiting",
  first_token_timeout: "no first token",
  upstream_stalled: "stalled",
  upstream_error_event: "error mid-stream",
  upstream_ended_early: "ended early",
  upstream_connection_lost: "connection lost",
  deadline_exceeded: "out of time",
  upstream_unreachable: "unreachable",
  upstream_rate_limited: "rate-limited upstream",
  upstream_rejected_request: "rejected",
  upstream_status: "error status",
  upstream_empty_answer: "empty answer",
  upstream_refused: "refused",
  no_target_available: "no target left",
  budget_exhausted: "over budget",
  budget_store_unavailable: "budget store down",
  skipped_circuit_open: "skipped (breaker)",
  skipped_budget: "skipped (budget)",
  skipped_budget_store_unavailable: "skipped (budget store down)",
  skipped_rate_limited: "skipped (rate-limited)",
  skipped_rejected: "skipped (rejected)",
  unauthorized: "key refused",
  forbidden: "not allowed",
  rate_limited: "rate-limited",
};

/**
 * Why an answer broke mid-stream (src/routing/failures.ts StreamBreak, plus a stall and the deadline):
 * the failover reasons, in a fixed order so each keeps its chart colour whichever ones are in the window.
 */
export const BREAKS = ["upstream_connection_lost", "upstream_ended_early", "upstream_stalled", "upstream_error_event", "deadline_exceeded"];

/** Token types (OpenTelemetry gen_ai.token.type), in a fixed order. */
export const TOKEN_TYPES = ["input", "output"];

/** How the next target carries an answer on after a failover (the config's `continuation`). */
export const METHOD: Record<string, { does: string; did: string }> = {
  prefill: { does: "continues the text", did: "continued the text" },
  instruction: { does: "continues by instruction", did: "continued by instruction" },
  restart: { does: "starts over", did: "started over" },
};

/** Labels whose values are machine words; every other label (model, route, provider, …) is shown as it is. */
const BY_LABEL: Record<string, Record<string, string>> = {
  outcome: OUTCOME,
  result: OUTCOME,
  reason: OUTCOME,
  method: Object.fromEntries(Object.entries(METHOD).map(([key, words]) => [key, words.does])),
};

/** The short name for one label's value, or the value itself when there's none. */
export function shortLabel(label: string, value: string): string {
  return BY_LABEL[label]?.[value] ?? value;
}

/**
 * How a spend figure is counted, for its hint: budgets count spend at the shadow price or at the
 * config's prices, and either way it isn't what a provider bills.
 */
export function spendBasis(budgetBasis: string | undefined): string {
  if (budgetBasis === "shadow") return "at the shadow price, not a bill";
  if (budgetBasis === undefined) return "counted as budgets count it, not a bill";
  return "at the config's prices: an estimate, not a bill";
}
