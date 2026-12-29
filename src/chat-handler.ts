/**
 * One chat request, end to end: walk the route's chain until a target starts
 * answering, pass the answer back in the client's chosen form, and, if the
 * answer breaks part way through, continue it on another target. Settle usage
 * per attempt and log one trace line, plus lines per attempt and per failover.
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
 * After the first token (S3, docs/decisions/0003):
 * - The unfinished last word is held back, so what the client has seen always
 *   ends on a word boundary.
 * - If the answer breaks (error event, early end, lost connection, a gap longer
 *   than the provider's token-gap limit), the same chain walk runs again over
 *   the targets that can continue it (prefill first), sending what the client
 *   has seen as the start of the new target's reply.
 * - The new target's opening goes through the join cleaner (exercise 3), which
 *   holds it only until it can decide (at most 64 characters), then cleans it.
 *   The client gets a `failover` chunk, keep-alives while the new target
 *   starts, and one unbroken answer.
 * - Each attempt's usage is settled on its own (exact if the provider sent it,
 *   otherwise estimated and marked); the client's usage is their sum.
 * - Running out of the deadline, or the client leaving, ends the answer: no
 *   failover for those.
 *
 * Checkpoint 2:
 * - Thinking is a sign of life: a thought restarts the first-token limit and
 *   the token-gap limit (never past the deadline). The thought is never sent.
 * - A refusal with no text (content_filter) is the answer by default; a route
 *   with onRefusal "next" tries the next target instead.
 * - A 400 stops the walk for targets of the same dialect only; a target of
 *   another dialect gets its own, differently built request.
 * - A provider that refuses our key (401, 403, or a 400 its dialect reads as a
 *   bad key) is skipped like before, and logged as provider_auth_failed.
 *
 * Money (S4, docs/decisions/0004), when budgets are configured:
 * - Upstream max_tokens is never more than the route's maxOutputTokens, so the
 *   worst case is known before the call.
 * - Every attempt reserves its worst case first. A target the budget can't
 *   cover is skipped like an open circuit; if that leaves nobody, the client
 *   gets 402 budget_exhausted (or, part way through an answer, the answer ends
 *   there with a budget_exhausted error).
 * - An attempt that fails before its first text releases its hold. One that
 *   answered is written to the ledger and settled: before the next target is
 *   tried after a break, otherwise after the client has its answer. A
 *   first-token timeout is the exception (checkpoint 2): the provider had the
 *   request and may bill its input, so it gets an estimated, input-only row.
 *
 * Security (S6, docs/decisions/0006):
 * - On a route with personalData "redact", emails, phone numbers and card,
 *   Aadhaar and PAN numbers are replaced with placeholders before the first
 *   attempt, so no provider (and no continuation) ever sees them. The answer
 *   is kept in placeholder form, because a continuation is built from it;
 *   placeholders are restored only on the way to the client. A caller that
 *   brings its own redactor (the prompt runner) gets the placeholder form back
 *   and restores it itself, after its checks (checkpoint 2).
 * - User text is checked for signs of prompt injection. The flags go on the
 *   trace and the ledger rows; nothing is decided by them.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { ChatRequest } from "./api/chat-request.ts";
import type { ChatContext, ChatHandler, ResponseSink } from "./api/server.ts";
import { sendError, TIER_HEADER, TIER_ROUTE_HEADER } from "./api/server.ts";
import type { DialectName, Env, ResolvedTarget } from "./config.ts";
import type { LogFields } from "./log.ts";
import type { Hold, Money } from "./money/money.ts";
import type { LimitScope } from "./providers/dialect.ts";
import { createRedactor } from "./security/redact.ts";
import { suspicionsIn } from "./security/suspicious.ts";
import { startAttempt } from "./routing/attempt.ts";
import { chooseTier } from "./routing/difficulty/choose.ts";
import type { OpenStream } from "./routing/attempt.ts";
import type { CircuitBreaker } from "./routing/circuit-breaker.ts";
import { continuationCandidates, continuationRequest, targetKey } from "./routing/continuation.ts";
import { classify, describeFailure } from "./routing/failures.ts";
import type { AttemptFailure, StreamBreak } from "./routing/failures.ts";
import { createHealth } from "./routing/health.ts";
import type { Health } from "./routing/health.ts";
import { createRetryBudget, fullJitterMs } from "./routing/retry.ts";
import type { RetryBudget } from "./routing/retry.ts";
import { createHoldBack, createPassThrough } from "./stream/hold-back.ts";
import { cleanJoin as defaultCleanJoin } from "./stream/join-cleaner.ts";
import type { JoinResult, JoinWait } from "./stream/join-cleaner.ts";
import { createSseEncoder } from "./stream/sse-encoder.ts";
import type { FailoverInfo } from "./stream/sse-encoder.ts";
import type { StreamEvent } from "./stream/sse-parser.ts";
import { asAttributes, endSpan, meters, startAttemptSpan, traceIdOf } from "./telemetry.ts";
import type { Span } from "./telemetry.ts";
import type { Usage } from "./usage.ts";
import { estimateInputTokens, estimateTokens, settleUsage } from "./usage.ts";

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
  /** Cleans the join after a failover; may wait for more of the opening. Default: src/stream/join-cleaner.ts. */
  cleanJoin?: (seen: string, next: string, complete: boolean) => JoinResult | JoinWait;
  /** How often the client gets a keep-alive while the next target starts after a failover. Default 3 s. */
  keepAliveMs?: number;
  /** Budgets and the ledger. Without it nothing is reserved or recorded. */
  money?: Money;
}

/** Ways an answer can break after its first text arrived. */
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
  | "upstream_refused"
  | "no_target_available"
  | "budget_exhausted"
  | "budget_store_unavailable";

/** Backoff before the one retry of a transient 5xx: random(0, min(cap, base × 2^0)). */
const RETRY_BASE_MS = 250;
const RETRY_CAP_MS = 2_000;
/** A Retry-After longer than this means: don't wait, try the next target. */
const MAX_RETRY_WAIT_MS = 2_000;
/** Don't start an attempt with less time than this left before the deadline. */
const MIN_USEFUL_MS = 500;
/** The most of a continuing target's opening the join cleaner can wait for before it must decide (about 15–20 tokens). */
const JOIN_BUFFER_CHARS = 64;
const DEFAULT_KEEP_ALIVE_MS = 3_000;

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
};

/** One line of the "what was tried" list. */
type Tried =
  // restUntil: when a 429 rested the provider account or this model, when that rest ends (performance.now()
  // clock), read back from health so it's the rest the gateway enforces, not a second guess at it.
  | { target: ResolvedTarget; failure: AttemptFailure; code: string; retried: boolean; restUntil?: number }
  // reopensAt: when the open circuit lets its probe through (performance.now() clock), if known.
  | { target: ResolvedTarget; skipped: "circuit_open"; reopensAt?: number }
  | { target: ResolvedTarget; skipped: "rate_limited"; until: number; restScope: LimitScope }
  | { target: ResolvedTarget; skipped: "budget"; scope: string; resetsAt: number }
  | { target: ResolvedTarget; skipped: "budget_store_unavailable" }
  // A target of the same dialect already rejected the request with a 400.
  | { target: ResolvedTarget; skipped: "rejected" };

/** A target whose stream has started: its first answer text is in `stream.first`. */
interface Answering {
  target: ResolvedTarget;
  /** The request it was sent (the original, or a continuation). */
  sent: ChatRequest;
  stream: OpenStream;
  breaker: CircuitBreaker;
  probe: boolean;
  /** Its budget hold, when budgets are on. */
  hold: Hold | undefined;
  /** Its attempt span, open until its stream ends (S7). */
  span: Span;
}

type Walk = ({ status: "answering" } & Answering) | { status: "exhausted"; deadlineHit: boolean } | { status: "client_closed"; target: ResolvedTarget };

/** How one target's stream ended. */
type Pumped = { usage: Usage; received: number } & (
  | { kind: "finished"; finishReason: string }
  | { kind: "client_closed" }
  | { kind: "broken"; outcome: AnswerBreak; silentMs: number }
);

export function createChatHandler(options: ChatHandlerOptions): ChatHandler {
  const { env, fetch: send = fetch, random = Math.random, cleanJoin = defaultCleanJoin, money } = options;
  const keepAliveMs = options.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS;
  const health = options.health ?? createHealth();
  const budget = options.retryBudget ?? createRetryBudget();

  return async (context) => {
    const { res, signal, payer } = context;
    // Personal data is replaced before any provider sees it; the mapping lives only in this request
    // (or in the caller's run, if it brought a redactor: then the reply stays in placeholder form).
    // A tiered route's two tiers agree on personalData (startup checks it), so this holds whichever is chosen.
    const ownRedactor = context.redactor === undefined;
    const redactor = context.redactor ?? (context.route.personalData === "redact" ? createRedactor() : undefined);
    const messages = redactor === undefined ? context.request.messages : context.request.messages.map((message) => ({ ...message, content: redactor.redact(message.content) }));
    const untrusted = context.untrustedText ?? context.request.messages.filter((message) => message.role === "user").map((message) => message.content);
    const parent = context.traced?.span;
    // A tiered route picks its tier here: after redaction, before the first hold (ADR 0010). From here on
    // `route` is the tier's own route, so failover, money and checks run on its chain as on any route.
    const decision = context.route.difficulty === undefined ? undefined : chooseTier(context.route.difficulty, scoredText(context), context.tier);
    const route = decision?.route ?? context.route;
    if (decision !== undefined) {
      res.setHeader(TIER_HEADER, decision.tier);
      res.setHeader(TIER_ROUTE_HEADER, route.name);
      meters().routeDecisions.add(1, { route: context.route.name, tier: decision.tier, scorer: decision.scorer });
      parent?.setAttributes(asAttributes({ tier: decision.tier, tierRoute: route.name, scorer: decision.scorer, difficulty: decision.difficulty, scorerMs: decision.scorerMs }));
    }
    /** What the ledger records about the tier choice, on every row of this request. */
    const tierChoice = decision === undefined ? undefined : { tieredRoute: context.route.name, tier: decision.tier, scorer: decision.scorer, ...(decision.difficulty !== undefined ? { difficulty: decision.difficulty } : {}) };
    const suspicious = [...new Set(untrusted.flatMap(suspicionsIn))];
    for (const flag of suspicious) meters().suspicious.add(1, { route: route.name, flag });
    /** Every ledger row of this request points at its trace. */
    const traceId = traceIdOf(parent);
    // The route's output cap bounds every call, so a budget hold is a real worst case.
    const request = { ...context.request, messages, max_tokens: Math.min(context.request.max_tokens ?? route.maxOutputTokens, route.maxOutputTokens) };
    const started = performance.now();
    const deadline = started + route.deadlineMs;
    const elapsed = () => Math.round(performance.now() - started);
    const streaming = request.stream === true;
    let attempts = 0;
    const tried: Tried[] = [];
    /** Targets that failed in this request: they don't get to continue it. */
    const failed = new Set<string>();
    budget.onRequest();

    /** Called once, as the request ends: the log line, and the outcome and a summary for the span above. */
    const trace = (outcome: Outcome, target: ResolvedTarget | undefined, fields: LogFields = {}) => {
      if (context.traced !== undefined) context.traced.outcome = outcome;
      // Added, not set: a prompt run's repair shares the run's tally with its first call.
      if (context.tally !== undefined) context.tally.attempts += attempts;
      parent?.addEvent("failoverlm.chat", asAttributes({ outcome, attempts, model: target?.model, ...securityFields(), ...fields }));
      context.log("chat", {
        requestId: context.requestId,
        route: route.name,
        provider: target?.providerName,
        model: target?.model,
        stream: streaming,
        prompt: context.prompt === undefined ? undefined : `${context.prompt.id}@${context.prompt.version}`,
        ...(tierChoice !== undefined ? { tieredRoute: tierChoice.tieredRoute, tier: tierChoice.tier, scorer: tierChoice.scorer, difficulty: tierChoice.difficulty } : {}),
        outcome,
        totalMs: elapsed(),
        attempts,
        ...securityFields(),
        ...fields,
      });
    };
    /** Counts and flag names only: never the values or the mapping. */
    const securityFields = (): LogFields => {
      const redacted = redactor === undefined ? 0 : Object.values(redactor.counts()).reduce((sum, count) => sum + count, 0);
      const restore = redactor?.restoreCounts();
      return {
        redacted: redacted > 0 ? redacted : undefined,
        placeholdersRestored: restore !== undefined && restore.restored > 0 ? restore.restored : undefined,
        placeholdersUnmatched: restore !== undefined && restore.unmatched > 0 ? restore.unmatched : undefined,
        suspicious: suspicious.length > 0 ? suspicious.join(",") : undefined,
      };
    };
    const logAttempt = (event: "attempt" | "attempt_end", target: ResolvedTarget, result: string, fields: LogFields = {}) => {
      // Each call is counted once, when it ends, by how it ended (an answer that broke mid-stream is that
      // call's failure), and each skipped target once: the per-target error and skip rates.
      if (!(event === "attempt" && result === "answering")) {
        meters().attempts.add(1, { route: route.name, provider: target.providerName, model: target.model, result: result === "finished" ? "ok" : result });
      }
      if (result.startsWith("skipped_")) parent?.addEvent("failoverlm.skipped", { "failoverlm.target": targetKey(target), "failoverlm.reason": result.slice("skipped_".length) });
      context.log(event, {
        requestId: context.requestId,
        route: route.name,
        provider: target.providerName,
        model: target.model,
        result,
        ...fields,
      });
    };
    /** Writes an attempt's row and settles its hold, counting what it spent for a caller that asked (MCP's ask). */
    const settleHold = async (hold: Hold | undefined, result: Parameters<Hold["settle"]>[0]) => {
      const spent = (await hold?.settle(result)) ?? 0;
      if (context.tally !== undefined) context.tally.spentMicros += spent;
    };
    /** Reports a call the breaker let through. Neutral results are only reported for a probe, which must be resolved. */
    const report = (target: ResolvedTarget, breaker: CircuitBreaker, probe: boolean, result: "success" | "failure" | "neutral", probeVerdict: "success" | "failure") => {
      const outcome = result !== "neutral" ? result : probe ? probeVerdict : undefined;
      if (outcome === undefined) return;
      const now = performance.now();
      const before = breaker.state(now);
      breaker.record(now, outcome);
      const after = breaker.state(now);
      if (after === before) return;
      context.log("breaker", { provider: target.providerName, model: target.model, from: before, to: after });
      meters().breaker.add(1, { provider: target.providerName, model: target.model, from: before, to: after });
      parent?.addEvent("failoverlm.breaker", { "failoverlm.target": targetKey(target), "failoverlm.from": before, "failoverlm.to": after });
    };

    /**
     * Tries candidates in order until one starts answering: rests and open
     * circuits are skipped, a transient 5xx gets one retry, every attempt gets
     * what's left of the deadline. Used to start the answer and to continue it.
     *
     * A 400 stops a first walk (every target would refuse the same request) but
     * not a continuation: the request was already accepted, so a 400 there means
     * this target can't take this continuation (a model that rejects prefill).
     */
    const walk = async (
      candidates: readonly ResolvedTarget[],
      requestFor: (target: ResolvedTarget) => ChatRequest,
      continuing: boolean,
    ): Promise<Walk> => {
      let deadlineHit = false;
      /** Dialects that rejected this request with a 400: their other targets would too. */
      const rejectedBy = new Set<DialectName>();
      chain: for (const target of candidates) {
        if (rejectedBy.has(target.provider.dialect)) {
          tried.push({ target, skipped: "rejected" });
          logAttempt("attempt", target, "skipped_rejected");
          continue;
        }
        const asOf = performance.now();
        const restingUntil = health.restingUntil(target.providerName, asOf, target.model);
        if (restingUntil !== undefined) {
          const restScope = health.restingUntil(target.providerName, asOf) !== undefined ? "account" : "model";
          tried.push({ target, skipped: "rate_limited", until: restingUntil, restScope });
          logAttempt("attempt", target, "skipped_rate_limited", { restScope });
          continue;
        }
        const breaker = health.breaker(target);
        const sent = requestFor(target);

        for (let retry = 0; ; retry++) {
          const left = deadline - performance.now();
          if (left < MIN_USEFUL_MS) {
            deadlineHit = true;
            break chain;
          }
          const skipOpenCircuit = () => {
            if (retry === 0) {
              const reopensAt = breaker.reopensAt(performance.now());
              tried.push({ target, skipped: "circuit_open", ...(reopensAt !== undefined ? { reopensAt } : {}) });
              logAttempt("attempt", target, "skipped_circuit_open");
            }
          };
          // Looking doesn't use up a half-open breaker's probe, so an open circuit is skipped before reserving anything.
          if (breaker.state(performance.now()) === "open") {
            skipOpenCircuit();
            break;
          }
          let hold: Hold | undefined;
          if (money !== undefined) {
            const reservation = await money.reserve({
              ...payer,
              requestId: context.requestId,
              attemptNo: attempts + 1,
              route,
              target,
              sent,
              ...(context.prompt !== undefined ? { prompt: context.prompt } : {}),
              ...(suspicious.length > 0 ? { suspicious } : {}),
              ...(traceId !== undefined ? { traceId } : {}),
              ...(tierChoice !== undefined ? { tier: tierChoice } : {}),
              ...(context.via !== undefined ? { via: context.via } : {}),
            });
            if (reservation.status === "denied") {
              tried.push({ target, skipped: "budget", scope: reservation.scope, resetsAt: reservation.resetsAt });
              logAttempt("attempt", target, "skipped_budget");
              break;
            }
            if (reservation.status === "unavailable") {
              tried.push({ target, skipped: "budget_store_unavailable" });
              logAttempt("attempt", target, "skipped_budget_store_unavailable");
              break;
            }
            hold = reservation.hold;
          }
          const probe = breaker.state(performance.now()) === "half_open";
          if (!breaker.allow(performance.now())) {
            await hold?.release(); // another request took the half-open probe
            skipOpenCircuit();
            break;
          }

          attempts += 1;
          const span = startAttemptSpan(parent, {
            provider: target.providerName,
            model: target.model,
            attemptNo: attempts,
            route: route.name,
            afterFailover: continuing,
            probe,
            maxTokens: sent.max_tokens,
          });
          const attemptStarted = performance.now();
          const start = await startAttempt({
            target,
            request: sent,
            env,
            fetch: send,
            clientSignal: signal,
            firstTokenTimeoutMs: target.provider.firstTokenTimeoutMs,
            deadlineAt: deadline,
          });
          const attemptMs = Math.round(performance.now() - attemptStarted);

          // A refusal is the answer unless the route opts in to trying the next target.
          const refusalIsAnswer = start.status === "refused" && route.onRefusal === "stop";
          if (start.status === "failed" && start.failure.kind === "first_token_timeout") {
            // The provider had the request and may bill its input: an estimated, input-only row.
            await settleHold(hold, { usage: { inputTokens: estimateInputTokens(sent.messages), outputTokens: 0, estimated: true }, outcome: "broken", detail: "first_token_timeout" });
          } else if (start.status !== "answering" && !refusalIsAnswer) {
            await hold?.release(); // no answer, no cost
          }
          if (start.status === "client_closed") {
            report(target, breaker, probe, "neutral", start.responded ? "success" : "failure");
            logAttempt("attempt", target, "client_closed", { ms: attemptMs, probe });
            endSpan(span, "client_closed");
            return { status: "client_closed", target };
          }
          if (start.status === "answering") {
            logAttempt("attempt", target, "answering", { ms: attemptMs, probe });
            meters().ttft.record(attemptMs, { route: route.name, provider: target.providerName, model: target.model, after_failover: continuing });
            span.setAttribute("failoverlm.ttft_ms", attemptMs);
            return { status: "answering", target, sent, stream: start.stream, breaker, probe, hold, span };
          }
          if (start.status === "refused" && refusalIsAnswer) {
            // No text, so no first token to time: the refusal goes out as the answer (finish content_filter).
            logAttempt("attempt", target, "answering", { ms: attemptMs, probe, refused: true });
            return { status: "answering", target, sent, stream: start.stream, breaker, probe, hold, span };
          }

          const failure: AttemptFailure = start.status === "refused" ? { kind: "refused" } : start.failure;
          const failureClass = classify(failure);
          report(target, breaker, probe, failureClass.health, failure.kind === "status" ? "success" : "failure");
          let restUntil: number | undefined;
          if (failureClass.coolDownMs !== undefined) {
            const restsModel = failureClass.coolDownScope === "model" ? target.model : undefined;
            health.coolDown(target.providerName, performance.now() + failureClass.coolDownMs, restsModel);
            restUntil = health.restingUntil(target.providerName, performance.now(), target.model);
          }
          logAttempt("attempt", target, failureClass.code, {
            ms: attemptMs,
            probe,
            upstreamStatus: failure.kind === "status" ? failure.status : undefined,
            upstreamReason: failure.kind === "status" ? failure.known?.reason : undefined,
            restScope: failureClass.coolDownScope,
          });
          if (failure.kind === "status" && (failure.known !== undefined || failure.status === 401 || failure.status === 403)) {
            // Our key or our config, not their health: nothing fixes it but an operator, so say it loudly.
            context.log("provider_auth_failed", {
              requestId: context.requestId,
              provider: target.providerName,
              model: target.model,
              upstreamStatus: failure.status,
              upstreamReason: failure.known?.reason,
            });
          }
          endSpan(span, failureClass.code, {
            "error.type": failureClass.code,
            "failoverlm.ms": attemptMs,
            ...(failure.kind === "status" ? { "http.response.status_code": failure.status } : {}),
          });
          tried.push({ target, failure, code: failureClass.code, retried: retry > 0, ...(restUntil !== undefined ? { restUntil } : {}) });
          failed.add(targetKey(target));

          if (failureClass.then === "stop" && !continuing) {
            rejectedBy.add(target.provider.dialect);
            break;
          }
          if (failureClass.then === "retry" && retry === 0) {
            const retryAfterMs = failure.kind === "status" ? (failure.retryAfterMs ?? 0) : 0;
            const wait = Math.max(fullJitterMs(0, RETRY_BASE_MS, RETRY_CAP_MS, random), retryAfterMs);
            const timeAllows = wait <= MAX_RETRY_WAIT_MS && performance.now() + wait + MIN_USEFUL_MS <= deadline;
            if (timeAllows && budget.tryRetry()) {
              try {
                await sleep(wait, undefined, { signal });
              } catch {
                return { status: "client_closed", target };
              }
              continue;
            }
          }
          break;
        }
      }
      return { status: "exhausted", deadlineHit };
    };

    const first = await walk(route.targets, () => request, false);
    if (first.status === "client_closed") return trace("client_closed", first.target);
    if (first.status === "exhausted") {
      if (signal.aborted) return trace("client_closed", tried.at(-1)?.target);
      const error = chainError(tried, attempts, first.deadlineHit, performance.now());
      if (error.retryAfterSeconds !== undefined) res.setHeader("retry-after", String(error.retryAfterSeconds));
      const last = [...tried].reverse().find((entry) => "failure" in entry);
      trace(error.code, tried.at(-1)?.target, {
        upstreamStatus: last !== undefined && "failure" in last && last.failure.kind === "status" ? last.failure.status : undefined,
      });
      return sendError(res, error.status, error.type, error.message, undefined, error.code);
    }

    // ---- The answer: from here on, text may already be with the client. ----

    const ttftMs = elapsed();
    if (first.target !== route.targets[0]) meters().fallbacks.add(1, { route: route.name });
    const encoder = createSseEncoder({ id: `chatcmpl-${context.requestId}`, model: first.target.model, created: Math.floor(Date.now() / 1000) });
    // The last word is held back only if another target could carry the answer on (checkpoint 1):
    // otherwise it just delays the first word. A single reply keeps it, since nobody sees the wait,
    // and a break inside the first word can still restart unseen.
    const someoneCanContinue = continuationCandidates(route.targets, new Set([targetKey(first.target)])).length > 0;
    const holdBack = streaming && !someoneCanContinue ? createPassThrough() : createHoldBack();
    /** When the client got its first visible text (streaming): ttftMs is the provider's first token. */
    let firstVisibleMs: number | undefined;
    /**
     * Everything the client has been sent (streaming), or will be sent (a single reply), in the
     * model's form: with placeholders, if personal data was redacted. Continuations are built from it.
     */
    let emitted = "";
    /** Puts redacted values back on the way out; holds back a placeholder cut in half. */
    const restoring = ownRedactor ? redactor?.stream() : undefined;
    const usages: Usage[] = [];
    const failovers: FailoverInfo[] = [];
    let joinsBroken = 0;

    const write = (chunk: string) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, SSE_HEADERS);
      res.write(chunk);
    };
    const emit = (text: string) => {
      if (text === "") return;
      emitted += text;
      if (!streaming) return;
      const out = restoring === undefined ? text : restoring.push(text);
      if (out !== "") write(encoder.delta(out));
      if (firstVisibleMs === undefined && /\S/.test(out)) firstVisibleMs = elapsed();
    };
    /** Before a stream's last chunk: whatever the restorer still holds. */
    const flushRestoring = () => {
      const out = restoring?.flush() ?? "";
      if (streaming && out !== "") write(encoder.delta(out));
    };
    const fields = (): LogFields => {
      const total = sumUsage(usages);
      return {
        ttftMs,
        firstVisibleMs,
        inputTokens: total.inputTokens,
        outputTokens: total.outputTokens,
        usageEstimated: total.estimated,
        fallback: first.target !== route.targets[0],
        failovers: failovers.length,
        joinsBroken,
      };
    };

    /**
     * Reads one target's stream to its end. Text goes out through the hold-back;
     * after a failover (joinSeen set), the opening is first buffered and cleaned.
     */
    const pump = async (answering: Answering, joinSeen: string | undefined): Promise<Pumped> => {
      const { target, stream: upstream } = answering;
      let received = "";
      let opening = "";
      let joinPending = joinSeen !== undefined;
      let finishReason: string | undefined;
      let reported: { inputTokens: number; outputTokens: number; reasoningTokens?: number } | undefined;
      let upstreamError = false;
      let connectionLost = false;
      let lastTextAt = performance.now();

      /** Asks the cleaner about the opening so far; on a decision, sends it. `complete`: no more opening is coming. */
      const resolveJoin = (complete: boolean) => {
        const decided = cleanJoin(joinSeen ?? "", opening, complete);
        if ("wait" in decided && !complete) return;
        // A cleaner that still waits on a complete opening breaks its contract: show the opening as it came.
        const join: JoinResult = "wait" in decided ? { ok: true, text: opening } : decided;
        joinPending = false;
        if (!join.ok) {
          joinsBroken += 1;
          context.log("join_broken", { requestId: context.requestId, provider: target.providerName, model: target.model, reason: join.reason });
        }
        opening = "";
        emit(holdBack.push(join.text));
      };
      const gapTimer = setTimeout(() => upstream.cut("token_gap_timeout"), target.provider.tokenGapTimeoutMs);
      const gapLabels = { route: route.name, provider: target.providerName, model: target.model };
      const deadlineTimer = setTimeout(() => upstream.cut("deadline"), Math.max(0, deadline - performance.now()));
      const handle = (event: StreamEvent) => {
        switch (event.type) {
          case "delta": {
            gapTimer.refresh();
            const now = performance.now();
            if (received !== "") meters().tokenGap.record(now - lastTextAt, gapLabels);
            lastTextAt = now;
            received += event.text;
            if (joinPending) {
              opening += event.text;
              resolveJoin(opening.length >= JOIN_BUFFER_CHARS);
            } else {
              emit(holdBack.push(event.text));
            }
            break;
          }
          case "thinking":
            gapTimer.refresh(); // alive (checkpoint 2); the deadline timer still bounds the answer
            break;
          case "finish":
            finishReason = event.reason;
            break;
          case "usage":
            reported = {
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              ...(event.reasoningTokens !== undefined ? { reasoningTokens: event.reasoningTokens } : {}),
            };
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

      const usage = settleUsage(reported, answering.sent.messages, received);
      const base = { usage, received: received.length };
      if (signal.aborted) {
        upstream.cut("finished");
        return { ...base, kind: "client_closed" };
      }
      const { endedCleanly } = upstream.parser.end();
      if (endedCleanly && finishReason !== undefined) {
        if (joinPending) resolveJoin(true); // a continuation that ended before the cleaner decided
        return { ...base, kind: "finished", finishReason };
      }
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
      return { ...base, kind: "broken", outcome, silentMs: Math.round(performance.now() - lastTextAt) };
    };

    /**
     * The answer broke and can't be continued: end it honestly. The client keeps
     * everything that arrived, the held-back word included (`held`), then an error.
     */
    const fail = (outcome: AnswerBreak, target: ResolvedTarget, held: string, continuationTried: Tried[]) => {
      emit(held);
      flushRestoring();
      trace(outcome, target, fields());
      const message =
        FAILURE_MESSAGES[outcome] + (continuationTried.length > 0 ? `, and no target could continue it: ${describeTried(continuationTried)}` : "");
      if (streaming && res.headersSent) {
        // Part of the answer is already with the client: end with an error chunk and no [DONE].
        // Its code names the cause, as the 502 or 504 would (checkpoint 1).
        res.end(encoder.error(message, outcome));
        return;
      }
      if (outcome === "deadline_exceeded") return sendError(res, 504, "server_error", message, undefined, outcome);
      return sendError(res, 502, "upstream_error", message, undefined, outcome);
    };

    /**
     * The answer broke and the budget can't pay for anyone to continue it: it
     * ends where it broke, with budget_exhausted (or budget_store_unavailable),
     * so the caller can tell it from a provider failure.
     */
    const endForBudget = (brokeWith: AnswerBreak, stop: Tried & { skipped: string }, target: ResolvedTarget, held: string, continuationTried: Tried[]) => {
      emit(held);
      flushRestoring();
      const exhausted = stop.skipped === "budget";
      const code: Outcome = exhausted ? "budget_exhausted" : "budget_store_unavailable";
      trace(code, target, { ...fields(), brokeWith });
      const message =
        `${FAILURE_MESSAGES[brokeWith]}, and ` +
        (exhausted && "scope" in stop
          ? `the budget for ${stop.scope} can't pay to continue it (it resets at ${new Date(stop.resetsAt).toISOString()})`
          : "the budget store is unreachable, so nothing more can be spent") +
        `: ${describeTried(continuationTried)}`;
      if (streaming && res.headersSent) {
        res.end(encoder.error(message, code));
        return;
      }
      if (exhausted && "resetsAt" in stop) res.setHeader("retry-after", String(secondsUntil(stop.resetsAt)));
      return sendError(res, exhausted ? 402 : 503, exhausted ? "budget_error" : "server_error", message, undefined, code);
    };

    /** The answer is complete: flush the held-back word and finish. */
    const finish = (target: ResolvedTarget, finishReason: string) => {
      emit(holdBack.flush());
      flushRestoring();
      const total = sumUsage(usages);
      // A single reply is restored as a whole, before the trace counts what was restored. A caller's own
      // redactor gets the placeholder form: it restores after its checks.
      const text = streaming || redactor === undefined || !ownRedactor ? emitted : redactor.restore(emitted);
      trace("ok", target, { ...fields(), finishReason });
      if (streaming) {
        write(encoder.finish(finishReason));
        if (request.stream_options?.include_usage === true) write(encoder.usage(total));
        res.end(encoder.done());
        return;
      }
      sendCompletion(res, { id: `chatcmpl-${context.requestId}`, model: target.model, text, finishReason, usage: total, failovers });
    };

    let current: Answering = first;
    let joinSeen: string | undefined;
    for (;;) {
      const result = await pump(current, joinSeen);
      usages.push(result.usage);
      const { target, breaker, probe, hold } = current;
      const settle = () =>
        settleHold(hold, {
          usage: result.usage,
          outcome: result.kind === "finished" ? "ok" : result.kind,
          detail: result.kind === "finished" ? result.finishReason : result.kind === "broken" ? result.outcome : "client_closed",
        });
      logAttempt("attempt_end", target, result.kind === "broken" ? result.outcome : result.kind, {
        chars: result.received,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        usageEstimated: result.usage.estimated,
      });
      const where = { route: route.name, provider: target.providerName, model: target.model };
      meters().tokens.add(result.usage.inputTokens, { ...where, "gen_ai.token.type": "input" });
      meters().tokens.add(result.usage.outputTokens, { ...where, "gen_ai.token.type": "output" });
      endSpan(current.span, result.kind === "finished" ? "ok" : result.kind === "broken" ? result.outcome : "client_closed", {
        "gen_ai.usage.input_tokens": result.usage.inputTokens,
        "gen_ai.usage.output_tokens": result.usage.outputTokens,
        ...(result.kind === "finished" ? { "gen_ai.response.finish_reasons": [result.finishReason] } : {}),
        ...asAttributes({ chars: result.received, usageEstimated: result.usage.estimated, silentMs: result.kind === "broken" ? result.silentMs : undefined }),
      });

      if (result.kind === "client_closed") {
        report(target, breaker, probe, "neutral", "success");
        trace("client_closed", target, fields());
        return await settle();
      }
      if (result.kind === "finished") {
        report(target, breaker, probe, "success", "success");
        finish(target, result.finishReason); // the client has its answer before the money is written
        return await settle();
      }
      // Settled before anything else is reserved: this attempt's hold mustn't block its own continuation.
      await settle();

      // Running out of the caller's time isn't the target's fault; everything else is.
      report(target, breaker, probe, result.outcome === "deadline_exceeded" ? "neutral" : "failure", "success");
      failed.add(targetKey(target));
      // What the client has is the answer so far. The held-back word only goes out if nobody continues.
      const held = holdBack.flush();
      if (result.outcome === "deadline_exceeded" || deadline - performance.now() < MIN_USEFUL_MS) return fail(result.outcome, target, held, []);

      // An answer with an output schema (a prompt run) is never continued: another model writes a
      // different object (ADR 0003, checkpoint 1). It's a single reply nobody has seen yet, so it's
      // thrown away and the next target starts the answer again.
      const discardedChars = context.prompt !== undefined && !streaming ? emitted.length : 0;
      if (discardedChars > 0) emitted = "";
      const seen = emitted;
      if (seen !== "" && request.max_tokens !== undefined && request.max_tokens - estimateTokens(seen) < 1) {
        return finish(target, "length"); // it broke right at the caller's limit: nothing left to continue
      }
      const candidates = seen === "" ? route.targets.filter((candidate) => !failed.has(targetKey(candidate))) : continuationCandidates(route.targets, failed);

      const triedBefore = tried.length;
      const keepAlive = streaming && res.headersSent ? setInterval(() => write(encoder.keepAlive()), keepAliveMs) : undefined;
      // continuationRequest is only undefined when max_tokens is used up, which was checked just above.
      const next = await walk(candidates, (candidate) => continuationRequest(request, seen, candidate) ?? request, true);
      clearInterval(keepAlive);

      if (next.status === "client_closed") return trace("client_closed", next.target, fields());
      if (next.status === "exhausted") {
        if (signal.aborted) return trace("client_closed", target, fields());
        const continuationTried = tried.slice(triedBefore);
        const budgetStop = continuationTried.find((entry) => "skipped" in entry && (entry.skipped === "budget" || entry.skipped === "budget_store_unavailable"));
        if (budgetStop !== undefined && "skipped" in budgetStop) return endForBudget(result.outcome, budgetStop, target, held, continuationTried);
        return fail(result.outcome, target, held, continuationTried);
      }

      const info: FailoverInfo = {
        from: targetKey(target),
        to: targetKey(next.target),
        method: seen === "" ? "restart" : next.target.continuation === "prefill" ? "prefill" : "instruction",
        reason: result.outcome,
        seenChars: seen.length,
      };
      failovers.push(info);
      context.log("failover", {
        requestId: context.requestId,
        route: route.name,
        ...info,
        ...(discardedChars > 0 ? { discardedChars } : {}),
        silentMs: result.silentMs,
        atMs: elapsed(),
      });
      meters().failovers.add(1, { route: route.name, reason: info.reason, method: info.method });
      next.span.setAttributes(asAttributes({ continuation: info.method, failoverReason: info.reason, seenChars: info.seenChars, from: info.from }));
      if (streaming) write(encoder.failover(info, next.target.model));
      current = next;
      joinSeen = seen === "" ? undefined : seen;
    }
  };
}

function sumUsage(usages: readonly Usage[]): Usage {
  return usages.reduce<Usage>(
    (total, usage) => ({
      inputTokens: total.inputTokens + usage.inputTokens,
      outputTokens: total.outputTokens + usage.outputTokens,
      estimated: total.estimated || usage.estimated,
    }),
    { inputTokens: 0, outputTokens: 0, estimated: false },
  );
}

interface ChainError {
  status: number;
  type: string;
  code: Outcome;
  message: string;
  retryAfterSeconds?: number;
}

/** "a/x HTTP 503; b/y skipped (circuit open)": what was tried, for error messages. */
function describeTried(tried: readonly Tried[]): string {
  return tried
    .map((entry) => {
      const name = targetKey(entry.target);
      if ("skipped" in entry) {
        const oneModel = entry.skipped === "rate_limited" && entry.restScope === "model";
        return `${name} skipped (${oneModel ? "model rate-limited" : SKIP_REASONS[entry.skipped]})`;
      }
      return `${name} ${describeFailure(entry.failure)}${entry.retried ? " (retry)" : ""}`;
    })
    .join("; ");
}

const SKIP_REASONS: Record<(Tried & { skipped: string })["skipped"], string> = {
  circuit_open: "circuit open",
  rate_limited: "provider rate-limited",
  budget: "over budget",
  budget_store_unavailable: "budget store unreachable",
  rejected: "a target with the same API rejected the request",
};

function secondsUntil(ms: number): number {
  return Math.max(1, Math.ceil((ms - Date.now()) / 1000));
}

/** The honest error when no target answered: why, and everything that was tried. */
function chainError(tried: Tried[], attempts: number, stoppedByDeadline: boolean, now: number): ChainError {
  // The deadline also counts if it cut the last attempts short, not only if it stopped the next one starting.
  const deadlineHit =
    stoppedByDeadline || tried.some((entry) => "failure" in entry && entry.failure.kind === "first_token_timeout" && entry.failure.cutByDeadline);
  const list = describeTried(tried);
  const lastAttempt = [...tried].reverse().find((entry) => "failure" in entry);

  // The last call made was refused as malformed (and no other dialect answered after it).
  if (lastAttempt !== undefined && "failure" in lastAttempt && lastAttempt.code === "upstream_rejected_request") {
    return {
      status: 400,
      type: "invalid_request_error",
      code: "upstream_rejected_request",
      message: `the provider rejected the request, so no other target with the same API was tried: ${list}`,
    };
  }
  // The gateway chose not to call: the caller's remedy is budget, not waiting for a provider.
  const overBudget = tried.find((entry) => "skipped" in entry && entry.skipped === "budget");
  if (overBudget !== undefined && "resetsAt" in overBudget) {
    return {
      status: 402,
      type: "budget_error",
      code: "budget_exhausted",
      message: `the budget for ${overBudget.scope} is used up; it resets at ${new Date(overBudget.resetsAt).toISOString()}: ${list}`,
      retryAfterSeconds: secondsUntil(overBudget.resetsAt),
    };
  }
  if (tried.some((entry) => "skipped" in entry && entry.skipped === "budget_store_unavailable")) {
    return {
      status: 503,
      type: "server_error",
      code: "budget_store_unavailable",
      message: `the budget store is unreachable, and this gateway has spent its allowance for that: ${list}`,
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
  const code = (lastAttempt !== undefined && "failure" in lastAttempt ? lastAttempt.code : "upstream_status") as Outcome;
  // A rest or a cool-down already known says when a retry could get further (checkpoint 1).
  const retryAfterSeconds = soonestRetrySeconds(tried, now);
  return { status: 502, type: "upstream_error", code, message: `no target could answer: ${list}`, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) };
}

/**
 * When the first rest or cool-down ends, in whole seconds (at least 1). Each rest is the one
 * the gateway enforces: a skipped target's rest, or the rest a 429 started (30 s when it sent
 * no Retry-After, and never past 10 min), so a caller who obeys it isn't refused again. A
 * cool-down is an open circuit's, until its probe is let through.
 */
function soonestRetrySeconds(tried: Tried[], now: number): number | undefined {
  const all = tried.flatMap((entry) => {
    if ("skipped" in entry) {
      if (entry.skipped === "rate_limited") return [entry.until];
      if (entry.skipped === "circuit_open" && entry.reopensAt !== undefined) return [entry.reopensAt];
      return [];
    }
    return entry.restUntil !== undefined ? [entry.restUntil] : [];
  });
  if (all.length === 0) return undefined;
  return Math.max(1, Math.ceil((Math.min(...all) - now) / 1000));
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
  res: ResponseSink,
  answer: { id: string; model: string; text: string; finishReason: string; usage: Usage; failovers: FailoverInfo[] },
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
      ...(answer.failovers.length > 0 ? { failovers: answer.failovers } : {}),
    }),
  );
}

/**
 * The text a tiered route's scorer reads: a prompt run's variables (its template is the same every time),
 * else the last user message. The scorer sees placeholders where a provider would (design doc §5); a
 * throwaway redactor makes them, so the request's own redaction counts stay as they are.
 */
function scoredText(context: ChatContext): string {
  const text = context.untrustedText !== undefined ? context.untrustedText.join("\n") : (context.request.messages.findLast((message) => message.role === "user")?.content ?? "");
  return context.route.personalData === "redact" ? createRedactor().redact(text) : text;
}
