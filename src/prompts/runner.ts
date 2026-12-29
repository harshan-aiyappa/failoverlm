/**
 * One run of a registered prompt (POST /v1/prompts/run): fill in its
 * variables, send it down the route's chain like any chat request (failover,
 * budgets and the ledger included), check what comes back, and return the
 * checked value.
 *
 * - Never streamed: the output is checked whole before the caller sees any of
 *   it (Lesson 6).
 * - At most one repair: the model gets its reply back with the checks' exact
 *   errors and is asked once to correct it. Repair loops cost tokens and
 *   rarely converge; a second failure is an honest 502.
 * - The repair is its own chat request, `<request id>.repair`, so the ledger
 *   shows what the repair cost.
 * - Upstream errors (402, 429, 502, 504…) reach the caller as the chat
 *   handler wrote them, and the request's outcome is the chat handler's
 *   (budget_exhausted, deadline_exceeded…), so the SLI counts the real reason.
 * - Traced (S7): a failoverlm.prompt_run span holds each call's attempt spans
 *   and a failoverlm.checks span per check.
 * - Personal data (checkpoint 2): on a route that redacts, the run owns one
 *   redactor for both calls. The checks and the repair see the model's text,
 *   placeholders and all, so a restored email can't push a summary over its
 *   word limit; the values go back into the checked output just before it's
 *   sent. Errors in a 502 quote the model's text, so they show placeholders.
 */
import type { ChatMessage, ChatRequest } from "../api/chat-request.ts";
import { captureResponse } from "../api/capture.ts";
import type { ChatHandler, ChatTally, ResponseSink } from "../api/server.ts";
import { sendError, TIER_HEADER, TIER_ROUTE_HEADER } from "../api/server.ts";
import type { ResolvedRoute, Tier } from "../config.ts";
import type { PresetTier } from "../routing/difficulty/choose.ts";
import type { Logger } from "../log.ts";
import type { Payer } from "../money/money.ts";
import { checkOutput as defaultCheck } from "../checks/output-checks.ts";
import { createRedactor } from "../security/redact.ts";
import type { Redactor } from "../security/redact.ts";
import type { CheckResult, ModelOutput, OutputSpec } from "../checks/types.ts";
import type { Prompt } from "./registry.ts";
import { promptKey, renderPrompt } from "./registry.ts";
import { asAttributes, endSpan, meters, startSpan } from "../telemetry.ts";
import type { Traced } from "../telemetry.ts";

export interface PromptRunContext {
  requestId: string;
  prompt: Prompt;
  /** How this version was chosen, for the log: named by the request, the config's pin, its canary, or the latest. */
  selectedBy: "request" | "pin" | "canary" | "latest";
  route: ResolvedRoute;
  variables: Readonly<Record<string, string>>;
  /** On a tiered route: the tier the caller picked (already checked by the server). Without it the scorer chooses. */
  tier?: Tier;
  payer: Payer;
  res: ResponseSink;
  signal: AbortSignal;
  log: Logger;
  /** The parent for this run's span, and where it says how the request ended (S7). */
  traced?: Traced;
  /** What came in through, for every ledger row of the run: `http` by default, `mcp:prompt.<id>` from MCP. */
  via?: string;
  /** Counts the run's attempts and what they cost, both calls together (the MCP tool reports them). */
  tally?: ChatTally;
}

export type PromptRunHandler = (context: PromptRunContext) => Promise<void>;

export interface PromptRunnerOptions {
  chat: ChatHandler;
  /** The output checks. Default: src/checks/output-checks.ts (exercise 5). */
  check?: (output: ModelOutput, spec: OutputSpec) => CheckResult;
}

/** The message after a failed check: the errors, exactly, and one request to correct them. */
export function repairMessage(errors: readonly string[], format: "text" | "json"): string {
  return (
    `Your reply failed these checks:\n${errors.map((error) => `- ${error}`).join("\n")}\n` +
    `Reply again with only the corrected ${format === "json" ? "JSON object" : "text"}, and nothing else.`
  );
}

interface Completion {
  text: string;
  finishReason: string;
  model: string;
  usage: { prompt_tokens: number; completion_tokens: number; estimated?: boolean };
  failovers: unknown[];
}

type Called =
  | { ok: true; completion: Completion; headers: Record<string, string> }
  | { ok: false; status: number; headers: Record<string, string>; body: string; outcome: string | undefined };

export function createPromptRunner({ chat, check = defaultCheck }: PromptRunnerOptions): PromptRunHandler {
  return async (context) => {
    const { prompt, route, res, log } = context;
    const started = performance.now();
    const key = promptKey(prompt);
    const span = startSpan(
      "failoverlm.prompt_run",
      { "failoverlm.prompt.id": prompt.id, "failoverlm.prompt.version": prompt.version, "failoverlm.prompt.selected_by": context.selectedBy, "failoverlm.route": route.name },
      context.traced?.span,
    );
    /** Called once, as the run ends: the log line, the metric, the span and the outcome for the server. */
    const trace = (outcome: string, fields: Record<string, string | number | boolean | undefined> = {}, requestOutcome = outcome) => {
      log("prompt_run", {
        requestId: context.requestId,
        prompt: key,
        selectedBy: context.selectedBy,
        route: route.name,
        outcome,
        ms: Math.round(performance.now() - started),
        ...fields,
      });
      if (context.traced !== undefined) context.traced.outcome = requestOutcome;
      meters().promptRuns.add(1, { prompt: key, route: route.name, outcome });
      endSpan(span, outcome, asAttributes(fields));
    };

    const rendered = renderPrompt(prompt, context.variables);
    if (!rendered.ok) {
      trace("invalid_variables");
      return sendError(res, 400, "invalid_request_error", rendered.message, "variables", "invalid_variables");
    }
    // One mapping for the whole run: the repair sees the same placeholders the first answer used.
    const redactor = route.personalData === "redact" ? createRedactor() : undefined;

    const base: ChatRequest = {
      model: route.name,
      messages: rendered.messages,
      stream: false,
      ...(prompt.params.temperature !== undefined ? { temperature: prompt.params.temperature } : {}),
      ...(prompt.params.max_tokens !== undefined ? { max_tokens: prompt.params.max_tokens } : {}),
    };
    const call = async (messages: ChatMessage[], requestId: string, tier: PresetTier | undefined): Promise<Called> => {
      const sink = captureResponse();
      const traced: Traced = { span };
      await chat({
        requestId,
        request: { ...base, messages },
        route,
        payer: context.payer,
        prompt: { id: prompt.id, version: prompt.version },
        // Only the caller's values are untrusted: the template around them is ours.
        untrustedText: Object.values(context.variables),
        ...(redactor !== undefined ? { redactor } : {}),
        ...(tier !== undefined ? { tier } : {}),
        ...(context.via !== undefined ? { via: context.via } : {}),
        ...(context.tally !== undefined ? { tally: context.tally } : {}),
        res: sink,
        signal: context.signal,
        log,
        traced,
      });
      const { status, headers, body } = sink.captured();
      if (status !== 200) return { ok: false, status, headers, body, outcome: traced.outcome };
      return { ok: true, completion: completionOf(body), headers };
    };
    const relay = (failed: Extract<Called, { ok: false }>, repairs: number) => {
      if (failed.status === 0) return trace("client_closed", { repairs }); // the client left: nothing to send
      trace("upstream_error", { repairs, status: failed.status, chatOutcome: failed.outcome }, failed.outcome ?? "upstream_error");
      res.writeHead(failed.status, { ...failed.headers, "content-type": failed.headers["content-type"] ?? "application/json" });
      res.end(failed.body);
    };

    const checked = (completion: Completion): CheckResult => {
      const checks = startSpan("failoverlm.checks", { "failoverlm.prompt.id": prompt.id, "failoverlm.prompt.version": prompt.version }, span);
      const verdict = check({ text: completion.text, finishReason: completion.finishReason }, prompt.spec);
      // Counts only: error texts can quote the model's output.
      checks.setAttributes({ "failoverlm.checks.result": verdict.status, "failoverlm.checks.errors": verdict.status === "ok" ? 0 : verdict.errors.length });
      if (verdict.status === "ok") checks.setAttribute("failoverlm.checks.cheap_fix", verdict.cheapFix);
      checks.end();
      return verdict;
    };

    const first = await call(rendered.messages, context.requestId, context.tier !== undefined ? { tier: context.tier, by: "override" } : undefined);
    if (!first.ok) return relay(first, 0);
    // On a tiered route the repair keeps the first answer's tier, so one run stays on one chain (D3 escalates it instead).
    const firstTier = first.headers[TIER_HEADER];
    const repairTier: PresetTier | undefined = firstTier === "fast" || firstTier === "strong" ? { tier: firstTier, by: "repair" } : undefined;
    let lastHeaders = first.headers;
    let result = checked(first.completion);
    const completions = [first.completion];

    if (result.status === "repair") {
      const errors = result.errors;
      const messages: ChatMessage[] = [
        ...rendered.messages,
        { role: "assistant", content: first.completion.text },
        { role: "user", content: repairMessage(errors, prompt.format) },
      ];
      const second = await call(messages, `${context.requestId}.repair`, repairTier);
      if (!second.ok) return relay(second, 1);
      completions.push(second.completion);
      lastHeaders = second.headers;
      result = checked(second.completion);
    }

    const repairs = completions.length - 1;
    // Error texts can quote the model's output, so the log keeps only how many there were.
    if (result.status === "fail") {
      trace(`output_${result.reason}`, { repairs, errors: result.errors.length });
      const why = result.reason === "truncated" ? "was cut off at max_tokens" : "was filtered by the provider";
      return sendError(res, 502, "upstream_error", `${key}: the reply ${why}`, undefined, `output_${result.reason}`);
    }
    if (result.status === "repair") {
      trace("output_check_failed", { repairs, errors: result.errors.length });
      return sendError(res, 502, "upstream_error", `${key}: the reply failed its checks after one repair: ${result.errors.join("; ")}`, undefined, "output_check_failed");
    }

    const last = completions.at(-1) as Completion;
    const usage = completions.reduce(
      (total, completion) => ({
        prompt_tokens: total.prompt_tokens + completion.usage.prompt_tokens,
        completion_tokens: total.completion_tokens + completion.usage.completion_tokens,
        estimated: total.estimated || completion.usage.estimated === true,
      }),
      { prompt_tokens: 0, completion_tokens: 0, estimated: false },
    );
    const failovers = completions.flatMap((completion) => completion.failovers);
    // Checked as the model wrote it; the caller gets its own values back.
    const output = redactor === undefined ? result.value : restoreValues(result.value, redactor);
    const restored = redactor?.restoreCounts();
    trace(repairs > 0 ? "repaired" : "ok", {
      repairs,
      cheapFix: result.cheapFix,
      model: last.model,
      ...(lastHeaders[TIER_HEADER] !== undefined ? { tier: lastHeaders[TIER_HEADER] } : {}),
      // Only when redaction ran and found something, so a plain run logs what it always did.
      ...(restored !== undefined && restored.restored > 0 ? { placeholdersRestored: restored.restored } : {}),
      ...(restored !== undefined && restored.unmatched > 0 ? { placeholdersUnmatched: restored.unmatched } : {}),
    });
    // The tier headers the chat handler set on the last answer, so a prompt run says what a chat would.
    const tierHeaders = Object.fromEntries([TIER_HEADER, TIER_ROUTE_HEADER].flatMap((name) => (lastHeaders[name] !== undefined ? [[name, lastHeaders[name]]] : [])));
    res.writeHead(200, { "content-type": "application/json", ...tierHeaders });
    res.end(
      JSON.stringify({
        id: `prompt-${context.requestId}`,
        object: "prompt.run",
        created: Math.floor(Date.now() / 1000),
        prompt: { id: prompt.id, version: prompt.version },
        route: route.name,
        model: last.model,
        output,
        checks: { cheap_fix: result.cheapFix, repaired: repairs > 0 },
        usage: {
          prompt_tokens: usage.prompt_tokens,
          completion_tokens: usage.completion_tokens,
          total_tokens: usage.prompt_tokens + usage.completion_tokens,
          ...(usage.estimated ? { estimated: true } : {}),
        },
        ...(failovers.length > 0 ? { failovers } : {}),
      }),
    );
  };
}

/** The checked output with every placeholder this run minted put back: in text, or in each string of a JSON value. */
function restoreValues(value: unknown, redactor: Redactor): unknown {
  if (typeof value === "string") return redactor.restore(value);
  if (Array.isArray(value)) return value.map((item) => restoreValues(item, redactor));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreValues(item, redactor)]));
  }
  return value;
}

/** The parts of the chat handler's single JSON reply the runner needs. */
function completionOf(body: string): Completion {
  const parsed = JSON.parse(body) as {
    model: string;
    choices: { message: { content: string }; finish_reason: string }[];
    usage: Completion["usage"];
    failovers?: unknown[];
  };
  const choice = parsed.choices[0];
  if (choice === undefined) throw new Error("the chat handler replied with no choice");
  return { text: choice.message.content, finishReason: choice.finish_reason, model: parsed.model, usage: parsed.usage, failovers: parsed.failovers ?? [] };
}
