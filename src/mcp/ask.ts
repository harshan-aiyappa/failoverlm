/**
 * The MCP tool `ask` (v1.1, slice M2, ADR 0011): a chat request through one
 * of the key's routes, answered as one tool result.
 *
 * It is the HTTP API's non-streamed chat, called in process, so nothing about
 * it is new: the same route checks in the same order, the same parsing of the
 * request, then the chat handler itself, writing to a captured response (as
 * the prompt runner does). Failover, budget holds, redaction, the ledger and
 * the spans are therefore exactly the HTTP API's. What differs:
 *
 * - Every ledger row says `via: mcp:ask`.
 * - Refusals are tool results with `isError: true`, carrying the code, the
 *   message and the HTTP status the same request would have got, plus
 *   `retryAfterSeconds` where the HTTP API sends Retry-After (decision 9).
 * - The request's SLI outcome is the one the chat handler recorded, so an
 *   `ask` counts exactly as the same HTTP request would.
 * - A client that closes the connection cancels it, like a caller leaving
 *   the HTTP API: the gateway's own signal aborts the chat handler.
 */
import { captureResponse } from "../api/capture.ts";
import { parseChatRequest } from "../api/chat-request.ts";
import type { ChatHandler, ChatTally } from "../api/server.ts";
import { TIER_HEADER, TIER_ROUTE_HEADER } from "../api/server.ts";
import { resolveRoute, routeNames } from "../config.ts";
import type { GatewayConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import { statusOutcome, traceIdOf } from "../telemetry.ts";
import type { Span, Traced } from "../telemetry.ts";
import { ok, toolError } from "./tools.ts";
import type { AskArgs, Caller, ToolResult } from "./tools.ts";

export const ASK_VIA = "mcp:ask";

/** One /mcp request, as the gateway's server described it. */
export interface AskCall {
  caller: Caller;
  requestId: string;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
  /** The request's root span (POST /mcp): the chat handler's attempt spans are its children. */
  span: Span;
  /** Where ask says what the request was, for the request log and the SLI: better than its result can. */
  report: { outcome?: string; route?: string };
}

export interface AskDeps {
  config: GatewayConfig;
  chat: ChatHandler;
  log: Logger;
}

/** The single JSON reply the chat handler sends a caller that didn't ask to stream. */
interface Completion {
  model: string;
  choices: { message: { content: string }; finish_reason: string }[];
  usage: { prompt_tokens: number; completion_tokens: number; estimated?: boolean };
  failovers?: unknown[];
}

export async function ask(args: AskArgs, call: AskCall, { config, chat, log }: AskDeps): Promise<ToolResult> {
  const { caller, report, span } = call;
  const key = caller.key;

  // As on the HTTP API: an unknown route names only the routes this key may use; a known one outside the key is refused.
  const route = resolveRoute(config, args.route);
  if (route === undefined) {
    report.outcome = "not_found";
    const allowed = key?.routes ?? null;
    const names = routeNames(config).filter((name) => allowed === null || allowed.includes(name));
    const list = allowed === null ? `configured routes: ${names.join(", ")}` : `routes this key may use: ${names.join(", ") || "none"}`;
    return toolError("model_not_found", `unknown route "${args.route}"; ${list}`, { status: 404 });
  }
  report.route = route.name;
  span.setAttributes({ "failoverlm.route": route.name, "gen_ai.request.model": args.route });
  if (key !== undefined && key.routes !== null && !key.routes.includes(route.name)) {
    report.outcome = "forbidden";
    return toolError("route_not_allowed", `this key may not use route "${route.name}"`, { status: 403 });
  }
  // The HTTP API's own parser, so a request ask accepts is one the HTTP API accepts, and refused the same way.
  const parsed = parseChatRequest({ model: args.route, messages: args.messages, ...(args.max_tokens !== undefined ? { max_tokens: args.max_tokens } : {}) });
  if (!parsed.ok) {
    report.outcome = "invalid_request";
    return toolError("invalid_request", parsed.message, { status: 400, ...(parsed.param !== undefined ? { param: parsed.param } : {}) });
  }
  // The tenant is the key's (the server set it); only the feature may be chosen here.
  const payer = { ...caller.payer, ...(args.feature !== undefined ? { feature: args.feature } : {}) };
  span.setAttributes({ "failoverlm.tenant": payer.tenant, "failoverlm.feature": payer.feature });
  if (config.money !== undefined && !Object.hasOwn(config.money.tenants, payer.tenant)) {
    // With a key, the operator issued it for a tenant the config doesn't know: theirs to fix, so it counts as bad.
    report.outcome = key !== undefined ? "tenant_not_configured" : "forbidden";
    return toolError("unknown_tenant", `tenant "${payer.tenant}" has no budget configured`, { status: 403 });
  }

  const sink = captureResponse();
  const tally: ChatTally = { attempts: 0, spentMicros: 0 };
  const traced: Traced = { span };
  try {
    await chat({ requestId: call.requestId, request: parsed.request, route, payer, via: ASK_VIA, tally, res: sink, signal: call.signal, log, traced });
  } catch (error) {
    log("error", { requestId: call.requestId, error: error instanceof Error ? error.name : "unknown" });
    report.outcome = "server_error";
    return toolError("server_error", "internal error", { status: 500 });
  }
  const { status, headers, body } = sink.captured();
  report.outcome = traced.outcome ?? statusOutcome(status, status !== 0);
  // The client left before the answer: nobody reads this, but the SDK needs a result.
  if (status === 0) return toolError("client_closed", "the client closed the request before the answer");

  if (status !== 200) {
    const error = (JSON.parse(body) as { error?: { message?: string; code?: string | null; param?: string | null } }).error;
    const retryAfter = Number(headers["retry-after"]);
    return toolError(error?.code ?? "upstream_error", error?.message ?? `HTTP ${status}`, {
      status,
      ...(Number.isInteger(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
    });
  }
  const completion = JSON.parse(body) as Completion;
  const [choice] = completion.choices;
  const tier = headers[TIER_HEADER];
  const traceId = traceIdOf(span);
  return ok({
    text: choice?.message.content ?? "",
    route: headers[TIER_ROUTE_HEADER] ?? route.name,
    ...(tier === "fast" || tier === "strong" ? { tier } : {}),
    model: completion.model,
    finishReason: choice?.finish_reason ?? "stop",
    attempts: tally.attempts,
    failovers: completion.failovers?.length ?? 0,
    usage: { inputTokens: completion.usage.prompt_tokens, outputTokens: completion.usage.completion_tokens, estimated: completion.usage.estimated === true },
    ...(config.money !== undefined ? { cost: { micros: tally.spentMicros, basis: config.money.budgetBasis } } : {}),
    requestId: call.requestId,
    ...(traceId !== undefined ? { traceId } : {}),
  });
}
