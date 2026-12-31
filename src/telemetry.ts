/**
 * Traces and metrics (S7, docs/learn/08, ADR 0007).
 *
 * The gateway uses only @opentelemetry/api, which does nothing until an SDK
 * is registered: scripts/gateway.ts registers one when OTEL_EXPORTER_OTLP_ENDPOINT
 * is set, and tests register in-memory ones. Without it, every call here is a
 * no-op and costs next to nothing.
 *
 * One trace per request:
 *
 *   POST /v1/prompts/run              server span: route, tenant, status, outcome, SLI
 *    └─ failoverlm.prompt_run          ticket-triage@1 (prompt runs only)
 *        ├─ chat mistral               one client span per call sent upstream (GenAI names)
 *        ├─ failoverlm.checks          ok / repair / fail, error count
 *        ├─ chat mistral               the repair call, if the checks asked for one
 *        └─ failoverlm.checks
 *
 *   POST /v1/chat/completions
 *    ├─ chat model-a                   broke after 40 characters: outcome upstream_stalled
 *    └─ chat model-b                   the continuation: failoverlm.continuation = prefill
 *
 * Parents are passed explicitly (`Traced`, through the request context), not
 * through a global context manager, so the tree is the same in tests and in
 * production. The same object carries the outcome back up: each layer writes
 * how its work ended, and the layer above reads it.
 *
 * Attributes are metadata only (ADR 0006): no prompt or answer text, no
 * personal data, no keys. Tenant is a span attribute (one request, one
 * tenant) but never a metric label: 10,000 tenants would be 10,000 times
 * the series. Per-tenant cost lives in the ledger.
 */
import { SpanKind, SpanStatusCode, context as otelContext, metrics, trace } from "@opentelemetry/api";
import type { Attributes, Span } from "@opentelemetry/api";

export type { Span } from "@opentelemetry/api";

const NAME = "failoverlm";

/** What a layer hands the layer it calls: the parent for its spans, and a place to say how it ended. */
export interface Traced {
  readonly span: Span;
  /** Set by the called layer. The server reads it for the request's SLI; the runner, for a relayed failure. */
  outcome?: string;
}

export function tracer() {
  return trace.getTracer(NAME);
}

/** A child of `parent`, or a root span if there's none. */
export function startSpan(name: string, attributes: Attributes, parent?: Span, kind: SpanKind = SpanKind.INTERNAL): Span {
  const ctx = parent === undefined ? otelContext.active() : trace.setSpan(otelContext.active(), parent);
  return tracer().startSpan(name, { kind, attributes }, ctx);
}

/** An outgoing model call, named and labelled by OpenTelemetry's GenAI conventions. */
export function startAttemptSpan(
  parent: Span | undefined,
  attempt: { provider: string; model: string; attemptNo: number; route: string; afterFailover: boolean; probe: boolean; maxTokens: number | undefined },
): Span {
  return startSpan(
    `chat ${attempt.model}`,
    {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": attempt.provider,
      "gen_ai.request.model": attempt.model,
      ...(attempt.maxTokens !== undefined ? { "gen_ai.request.max_tokens": attempt.maxTokens } : {}),
      "failoverlm.attempt": attempt.attemptNo,
      "failoverlm.route": attempt.route,
      "failoverlm.after_failover": attempt.afterFailover,
      "failoverlm.probe": attempt.probe,
    },
    parent,
    SpanKind.CLIENT,
  );
}

/**
 * Ends a span with an outcome. Its status follows the SLI: good is OK, bad is an error with the
 * outcome as its message, and excluded (the caller's own refusals, a caller that left mid-answer)
 * is left unset, as OpenTelemetry advises for a server's 4xx.
 */
export function endSpan(span: Span | undefined, outcome: string, attributes: Attributes = {}): void {
  if (span === undefined) return;
  span.setAttributes({ ...attributes, "failoverlm.outcome": outcome });
  const verdict = sli(outcome);
  if (verdict === "good") span.setStatus({ code: SpanStatusCode.OK });
  if (verdict === "bad") span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
  span.end();
}

/**
 * Log-style fields as span attributes: undefined and null dropped, names prefixed and in
 * snake_case (ttftMs → failoverlm.ttft_ms), as OpenTelemetry names attributes.
 */
export function asAttributes(fields: Readonly<Record<string, string | number | boolean | null | undefined>>): Attributes {
  const out: Attributes = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    out[`failoverlm.${name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`] = value;
  }
  return out;
}

/** The trace id to put on ledger rows, or undefined when nothing is recording. */
export function traceIdOf(span: Span | undefined): string | undefined {
  if (span === undefined) return undefined;
  const { traceId, traceFlags } = span.spanContext();
  return trace.isSpanContextValid(span.spanContext()) && (traceFlags & 1) === 1 ? traceId : undefined;
}

// ---- Metrics ----

/** Created on first use, so a MeterProvider registered at startup is the one they report to. */
let instruments: ReturnType<typeof createInstruments> | undefined;

function createInstruments() {
  const meter = metrics.getMeter(NAME);
  return {
    requests: meter.createCounter("failoverlm.requests", { unit: "{request}", description: "Requests, by route, outcome and whether they were good (the SLI)" }),
    attempts: meter.createCounter("failoverlm.attempts", { unit: "{attempt}", description: "Calls to a target, counted as they end, by result (ok, a failure before the first token, a break mid-stream); and targets skipped" }),
    ttft: meter.createHistogram("failoverlm.time_to_first_token", { unit: "ms", description: "From sending an attempt to its first answer text" }),
    tokenGap: meter.createHistogram("failoverlm.token_gap", { unit: "ms", description: "Between one piece of answer text and the next: the token-gap limit is tuned from its tail" }),
    duration: meter.createHistogram("failoverlm.request.duration", { unit: "ms", description: "Whole request, as the caller waited" }),
    failovers: meter.createCounter("failoverlm.failovers", { unit: "{failover}", description: "Answers continued on another target after a break" }),
    fallbacks: meter.createCounter("failoverlm.fallbacks", { unit: "{request}", description: "Answers that came from a target other than the route's first" }),
    breaker: meter.createCounter("failoverlm.breaker.transitions", { unit: "{transition}", description: "Circuit breaker state changes" }),
    budgetDenials: meter.createCounter("failoverlm.budget.denials", { unit: "{attempt}", description: "Attempts skipped because the budget couldn't cover them" }),
    tokens: meter.createCounter("failoverlm.tokens", { unit: "{token}", description: "Tokens used, input and output" }),
    cost: meter.createCounter("failoverlm.cost", { unit: "{micro_usd}", description: "Cost in micro-USD on the budget basis (shadow or real), for spend velocity" }),
    promptRuns: meter.createCounter("failoverlm.prompt.runs", { unit: "{run}", description: "Prompt runs by version and how they ended (ok, repaired, output_check_failed…)" }),
    suspicious: meter.createCounter("failoverlm.suspicious_inputs", { unit: "{request}", description: "Requests with signs of prompt injection (detection only)" }),
    routeDecisions: meter.createCounter("failoverlm.route_decisions", { unit: "{request}", description: "Tier choices on routes that route by difficulty, by route, tier and scorer (heuristic, override, repair)" }),
  };
}

/** The instruments, made on first use. */
export function meters(): ReturnType<typeof createInstruments> {
  instruments ??= createInstruments();
  return instruments;
}

/** For tests that register a new MeterProvider: forget instruments bound to the old one. */
export function resetMeters(): void {
  instruments = undefined;
}

/**
 * The SLI (docs/learn/08): a request is good if it got its answer: the chat finished, or the prompt
 * run's output passed its checks (first time or after the repair). The deadline is part of this:
 * a request past it ends deadline_exceeded, never ok.
 *
 * Refusals the caller caused (bad request, no key, wrong route, its own budget or rate) are
 * excluded, not bad: they are the gateway doing its job. A caller that left after its answer had
 * started (client_closed) is excluded too: it was being served. A caller that left before any of
 * its answer arrived (abandoned) is bad: that is what an outage looks like when callers time out
 * first (Stop 15, 11 Dec 2026; docs/slo.md). Everything else is bad, including every target being
 * rate-limited: the caller didn't get an answer, whoever's fault it was.
 */
export function sli(outcome: string): "good" | "bad" | "excluded" {
  if (GOOD.has(outcome)) return "good";
  if (EXCLUDED.has(outcome)) return "excluded";
  return "bad";
}

/** Everything not good and not excluded is bad: provider failures, timeouts, and the operator's own mistakes (tenant_not_configured). */
const GOOD = new Set(["ok", "repaired"]);
const EXCLUDED = new Set([
  "client_closed",
  // the server's own refusals (statusOutcome)
  "invalid_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "rate_limited",
  // the chat handler's and the runner's
  "budget_exhausted",
  "invalid_variables",
  // MCP requests other than tools/call: discovery and listing aren't service (ADR 0011)
  "mcp_housekeeping",
]);

/** The outcome of a request no handler reported on: the server's own refusals, by status. */
export function statusOutcome(status: number, finished: boolean): string {
  if (!finished) return "client_closed";
  if (status < 400) return "ok";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status < 500) return "invalid_request";
  if (status === 503) return "unavailable";
  return "server_error";
}
