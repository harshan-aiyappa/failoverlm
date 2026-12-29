/**
 * The gateway's HTTP layer: request ids, size limits, validation, route lookup,
 * who pays, OpenAI-style errors and one log line per request. What happens to
 * a valid chat request is the ChatHandler's job, and to a prompt run the
 * PromptRunHandler's, so this layer can be tested without a provider, and the
 * pipelines without HTTP.
 *
 * With tenant keys on (S6), a request's key is checked before its body is
 * read, and its rate is taken straight after (checkpoint 2): a request the
 * gateway refuses later, for bad JSON or an unknown route, still counts, so a
 * key can't make the gateway read big bodies faster than its rate. The key
 * decides the tenant (the tenant header may only repeat it), which routes it
 * may use, and its rate. Nothing in the body can change those. A 404 lists
 * only the routes the key may use.
 *
 * Each chat or prompt request is one trace (S7): this layer's server span is
 * its root, and it counts the request for the SLI with the outcome the handler
 * reported (src/telemetry.ts). That happens once the response has closed AND
 * the handler has finished (checkpoint 2): a caller who leaves early no longer
 * ends the span under a handler that is still writing to it. The duration is
 * still the caller's: from the request to the response closing.
 *
 * A request whose key belongs to a tenant with no budget is the operator's
 * mistake, not the caller's, so it counts against the SLI (checkpoint 2).
 *
 *   POST /v1/chat/completions   OpenAI-compatible chat, streamed or not
 *   POST /v1/prompts/run        a registered prompt, checked (S5)
 *   GET  /health
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { resolveRoute, routeNames } from "../config.ts";
import type { GatewayConfig, ResolvedRoute } from "../config.ts";
import type { Logger } from "../log.ts";
import { parseChatRequest } from "./chat-request.ts";
import type { ChatRequest } from "./chat-request.ts";
import type { Payer } from "../money/money.ts";
import type { PromptRegistry } from "../prompts/registry.ts";
import { selectPrompt } from "../prompts/registry.ts";
import type { PromptRunHandler } from "../prompts/runner.ts";
import type { PresetTier } from "../routing/difficulty/choose.ts";
import type { KeyAuth, TenantKey } from "../security/keys.ts";
import type { RateLimiter } from "../security/rate-limit.ts";
import { createRateLimiter } from "../security/rate-limit.ts";
import type { McpEndpoint } from "../mcp/endpoint.ts";
import type { Redactor } from "../security/redact.ts";
import { SpanKind } from "@opentelemetry/api";
import { endSpan, meters, sli, startSpan, statusOutcome, traceIdOf } from "../telemetry.ts";
import type { Traced } from "../telemetry.ts";
import { parsePromptRun } from "./prompt-request.ts";

/**
 * The part of an HTTP response the handlers write to. A real ServerResponse is
 * one; src/api/capture.ts is another, for a handler calling the chat handler
 * itself (the prompt runner).
 */
export interface ResponseSink {
  readonly headersSent: boolean;
  readonly destroyed: boolean;
  setHeader(name: string, value: string): unknown;
  writeHead(status: number, headers?: Record<string, string>): unknown;
  write(chunk: string): unknown;
  end(chunk?: string): unknown;
}

export interface ChatContext {
  requestId: string;
  request: ChatRequest;
  route: ResolvedRoute;
  /** Who pays: the tenant key's tenant (S6), or the tenant header when keys are off; the feature header. */
  payer: Payer;
  /** Set when the request is a run of a registered prompt (S5): recorded on every ledger row. */
  prompt?: { id: string; version: number };
  /**
   * The text to check for signs of prompt injection (S6). Default: the user messages. A prompt run
   * passes its variables, so its own template isn't checked as if a user wrote it.
   */
  untrustedText?: readonly string[];
  /**
   * The caller's own redactor (the prompt runner, checkpoint 2): used instead of a new one, and the
   * reply comes back in placeholder form, so the caller's checks see what the model wrote and the
   * caller restores the values after them. Without it, the route's personalData setting decides.
   */
  redactor?: Redactor;
  /**
   * On a tiered route: a tier already chosen, by the caller's x-failoverlm-tier header (checked here
   * against the route and the key) or by a prompt run's repair. Without it the scorer chooses.
   */
  tier?: PresetTier;
  /** How the request came in, when not over the HTTP API: `mcp:<tool>`, recorded on every ledger row (ADR 0011). */
  via?: string;
  /** Filled in by the chat handler before it returns, for a caller that reads no HTTP response of its own (MCP's ask). */
  tally?: ChatTally;
  res: ResponseSink;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
  log: Logger;
  /** The parent for this handler's spans, and where it says how the request ended (S7). */
  traced?: Traced;
}

/** What a chat request used, as its handler counted it. Both are added to, so one tally can count several requests (a prompt run and its repair). */
export interface ChatTally {
  /** Calls sent upstream, retries and continuations included. */
  attempts: number;
  /** What its attempts counted against the budget, in micro-dollars on the budget basis (0 with budgets off). */
  spentMicros: number;
}

export type ChatHandler = (context: ChatContext) => Promise<void>;

export interface GatewayServerOptions {
  config: GatewayConfig;
  chat: ChatHandler;
  log: Logger;
  /** Registered prompts (S5). Without it, /v1/prompts/run is a 404. */
  prompts?: {
    registry: PromptRegistry;
    run: PromptRunHandler;
    /** Serve versions that aren't in prompts.lock.json yet. */
    drafts?: boolean;
    /** Picks canary requests. Default Math.random. */
    random?: () => number;
  };
  /** Tenant keys (S6). Without it, the tenant header says who pays and nobody is refused for lack of a key. */
  auth?: { keys: KeyAuth; limiter: RateLimiter };
  /** Tools over MCP (v1.1, ADR 0011), served at /mcp when the config's `mcp` is on. Without it, /mcp is a 404. */
  mcp?: McpEndpoint;
}

const CHAT_PATH = "/v1/chat/completions";
const PROMPT_PATH = "/v1/prompts/run";
const MCP_PATH = "/mcp";
export const MAX_BODY_BYTES = 1_000_000;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
/**
 * Who pays. With tenant keys, the key names the tenant and the header may only repeat it; without
 * keys, the header names it. A missing header means default / unspecified.
 */
export const TENANT_HEADER = "x-failoverlm-tenant";
export const FEATURE_HEADER = "x-failoverlm-feature";
/**
 * On a tiered route (ADR 0010): in a response, the tier chosen and its route; in a request, the tier the
 * caller picks, honoured only where the route allows overrides and the key was made with --choose-tier.
 */
export const TIER_HEADER = "x-failoverlm-tier";
export const TIER_ROUTE_HEADER = "x-failoverlm-route";
/** A tenant or feature name. */
export const PAYER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** Per server: requests not yet fully done, and who is waiting for none to be left (see whenIdle). */
const inFlight = new WeakMap<Server, { count: number; waiters: (() => void)[] }>();

/**
 * Resolves true once every request the server has taken is fully done: answered, its ledger written
 * by the handler, then logged, counted and its root span ended. `server.close()` alone isn't that: it
 * waits for connections, and a request can still be settling its budget, writing its ledger row and
 * recording its SLI count after its client has the whole answer and the connection has closed. Stop the
 * stores and telemetry only after this, or that request's row, count and span race the shutdown.
 * Resolves false if requests are still running after `timeoutMs`, so a stuck one can't hold a
 * shutdown forever.
 */
export function whenIdle(server: Server, timeoutMs = 10_000): Promise<boolean> {
  const state = inFlight.get(server);
  if (state === undefined || state.count === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    state.waiters.push(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export function createGatewayServer({ config, chat, log, prompts, auth, mcp }: GatewayServerOptions): Server {
  const state = { count: 0, waiters: [] as (() => void)[] };
  const mcpConfig = mcp !== undefined && config.mcp?.enabled === true ? config.mcp : undefined;
  const mcpOrigins = new Set((mcpConfig?.allowedOrigins ?? []).map((origin) => new URL(origin).origin));
  const mcpLimiter = createRateLimiter();
  const server = createServer((req, res) => {
    const started = performance.now();
    state.count += 1;
    const header = req.headers["x-request-id"];
    const requestId = typeof header === "string" && CLIENT_REQUEST_ID.test(header) ? header : randomUUID();
    res.setHeader("x-request-id", requestId);

    // undefined when the target can't be read as a URL: "//", "http://", "//host:99999/" read as a
    // URL with a missing or bad host. `new URL` threw on those here, outside any catch, and the throw
    // stopped the whole process (found 14 Dec). URL.parse reads every other target exactly as before.
    const path = URL.parse(req.url ?? "/", "http://gateway")?.pathname;
    let routeName: string | undefined;
    let key: TenantKey | undefined;
    /** Set once the request is a chat or a prompt run: health checks and unknown paths aren't traced. */
    let traced: (Traced & { kind: "chat" | "prompt" | "mcp" }) | undefined;
    /** When the response closed (the caller's duration), and whether the handler has finished too. */
    let closedAt: number | undefined;
    let handled = false;
    res.on("close", () => {
      closedAt = performance.now();
      if (handled) record();
    });
    /** The log line, the SLI count and the end of the root span: once both the response and the handler are done. */
    const record = () => {
      try {
        recordOnce();
      } finally {
        state.count -= 1;
        if (state.count === 0) for (const wake of state.waiters.splice(0)) wake();
      }
    };
    const recordOnce = () => {
      const durationMs = (closedAt ?? performance.now()) - started;
      const traceId = traceIdOf(traced?.span);
      log("request", {
        requestId,
        method: req.method,
        path,
        route: routeName,
        ...(key !== undefined ? { key: key.prefix } : {}),
        status: res.statusCode,
        durationMs: Math.round(durationMs),
        completed: res.writableFinished,
        ...(traceId !== undefined ? { traceId } : {}),
      });
      if (traced === undefined) return;
      // A client that left before the response finished: client_closed if its answer had started
      // (headers go out with the first answer text, or with the failover notice when the first model
      // broke inside its first word), abandoned if nothing had reached it (docs/slo.md).
      const outcome = res.writableFinished ? (traced.outcome ?? statusOutcome(res.statusCode, true)) : res.headersSent ? "client_closed" : "abandoned";
      const labels = { route: routeName ?? "none", kind: traced.kind, sli: sli(outcome) };
      meters().requests.add(1, { ...labels, outcome });
      meters().duration.record(durationMs, labels);
      endSpan(traced.span, outcome, { "http.response.status_code": res.statusCode, "failoverlm.sli": labels.sli });
    };

    handle()
      .catch((error: unknown) => {
        log("error", { requestId, error: error instanceof Error ? error.name : "unknown" });
        if (!res.headersSent) sendError(res, 500, "server_error", "internal error");
        else res.destroy();
      })
      .finally(() => {
        handled = true;
        if (closedAt !== undefined) record();
      });

    async function handle(): Promise<void> {
      // Answered here, like an unknown path, so it is logged (without the target) and recorded like any request.
      if (path === undefined) return sendError(res, 400, "invalid_request_error", "the request target is not a path");
      if (path === "/health") {
        if (req.method !== "GET") return sendError(res, 405, "invalid_request_error", "use GET");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      const kind = path === CHAT_PATH ? "chat" : path === PROMPT_PATH && prompts !== undefined ? "prompt" : path === MCP_PATH && mcpConfig !== undefined ? "mcp" : undefined;
      if (kind === undefined) return sendError(res, 404, "invalid_request_error", `no route for ${path}`);
      if (req.method !== "POST") return sendError(res, 405, "invalid_request_error", "use POST");
      const span = startSpan(`POST ${path}`, { "http.request.method": "POST", "url.path": path, "failoverlm.request_id": requestId }, undefined, SpanKind.SERVER);
      const own: Traced & { kind: "chat" | "prompt" | "mcp" } = { span, kind };
      traced = own;

      // The key first: a caller without one never gets its body read. Then its rate, before the body too.
      if (auth !== undefined) {
        const check = await auth.keys.check(req.headers.authorization, req.socket.remoteAddress);
        if (!check.ok) {
          if (check.status === 401) res.setHeader("www-authenticate", 'Bearer realm="failoverlm"');
          if (check.status === 429) res.setHeader("retry-after", String(check.retryAfterSeconds));
          const type = check.status === 401 ? "invalid_request_error" : check.status === 429 ? "rate_limit_error" : "server_error";
          return sendError(res, check.status, type, check.message, undefined, check.code);
        }
        key = check.key;
        span.setAttribute("failoverlm.key_prefix", key.prefix);
        if (key.ratePerMinute !== null) {
          const decision = auth.limiter.take(key.id, key.ratePerMinute);
          if (!decision.ok) {
            res.setHeader("retry-after", String(decision.retryAfterSeconds));
            return sendError(res, 429, "rate_limit_error", `this key may send ${key.ratePerMinute} requests a minute`, undefined, "rate_limited");
          }
        }
      }

      if (kind === "mcp") return serveMcp(own);

      const raw = await readBody(req);
      if (raw === undefined) return sendError(res, 413, "invalid_request_error", `body is larger than ${MAX_BODY_BYTES} bytes`);
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return sendError(res, 400, "invalid_request_error", "body is not valid JSON");
      }

      let dispatch: (payer: Payer, signal: AbortSignal, tier: PresetTier | undefined) => Promise<void>;
      let resolved: ResolvedRoute;
      if (kind === "chat") {
        const parsed = parseChatRequest(json);
        if (!parsed.ok) return sendError(res, 400, "invalid_request_error", parsed.message, parsed.param);
        const route = resolveRoute(config, parsed.request.model);
        if (route === undefined) return unknownRoute(parsed.request.model, "model");
        routeName = route.name;
        resolved = route;
        span.setAttributes({ "failoverlm.route": route.name, "gen_ai.request.model": parsed.request.model, "failoverlm.stream": parsed.request.stream === true });
        dispatch = (payer, signal, tier) => chat({ requestId, request: parsed.request, route, payer, ...(tier !== undefined ? { tier } : {}), res, signal, log, traced: own });
      } else {
        const parsed = parsePromptRun(json);
        if (!parsed.ok) return sendError(res, 400, "invalid_request_error", parsed.message, parsed.param);
        const { request } = parsed;
        const route = resolveRoute(config, request.route);
        if (route === undefined) return unknownRoute(request.route, "route");
        routeName = route.name;
        resolved = route;
        span.setAttribute("failoverlm.route", route.name);
        const registered = prompts as NonNullable<typeof prompts>;
        // A canary is chosen per caller when keys are on (checkpoint 2), so one caller sees one version.
        const selected = selectPrompt(registered.registry, config.prompts, request.promptId, request.version, {
          ...registered,
          retired: config.retiredPrompts,
          ...(key !== undefined ? { caller: key.id } : {}),
        });
        if (!selected.ok) return sendError(res, selected.code === "prompt_retired" ? 410 : 404, "invalid_request_error", selected.message, "prompt", selected.code);
        dispatch = (payer, signal, tier) =>
          registered.run({
            requestId,
            prompt: selected.prompt,
            selectedBy: selected.selectedBy,
            route,
            variables: request.variables,
            payer,
            ...(tier !== undefined ? { tier: tier.tier } : {}),
            res,
            signal,
            log,
            traced: own,
          });
      }

      if (key !== undefined && key.routes !== null && !key.routes.includes(routeName ?? "")) {
        return sendError(res, 403, "permission_error", `this key may not use route "${routeName ?? ""}"`, kind === "chat" ? "model" : "route", "route_not_allowed");
      }
      const tier = chosenTier(resolved);
      if (typeof tier === "object" && "status" in tier) return sendError(res, tier.status, tier.status === 400 ? "invalid_request_error" : "permission_error", tier.message, undefined, tier.code);
      let payer = payerOf(req);
      if (typeof payer === "string") return sendError(res, 400, "invalid_request_error", payer, undefined, "invalid_payer");
      if (key !== undefined) {
        if (req.headers[TENANT_HEADER] !== undefined && payer.tenant !== key.tenant) {
          return sendError(res, 403, "permission_error", `this key belongs to tenant "${key.tenant}"; ${TENANT_HEADER} can't change that`, undefined, "tenant_mismatch");
        }
        payer = { tenant: key.tenant, feature: payer.feature, keyId: key.id };
      }
      span.setAttributes({ "failoverlm.tenant": payer.tenant, "failoverlm.feature": payer.feature });
      if (config.money !== undefined && !Object.hasOwn(config.money.tenants, payer.tenant)) {
        // With a key, the operator issued it for a tenant the config doesn't know: theirs to fix, so it counts as bad.
        if (key !== undefined) own.outcome = "tenant_not_configured";
        return sendError(res, 403, "permission_error", `tenant "${payer.tenant}" has no budget configured`, undefined, "unknown_tenant");
      }

      const clientGone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) clientGone.abort();
      });
      await dispatch(payer, clientGone.signal, tier);
    }

    /**
     * The tier the caller picked with x-failoverlm-tier, if any: allowed only on a tiered route that lets
     * callers override, and (with keys on) only for a key made with --choose-tier (ADR 0010, decision 6).
     */
    function chosenTier(route: ResolvedRoute): PresetTier | undefined | { status: 400 | 403; message: string; code: string } {
      const header = req.headers[TIER_HEADER];
      if (header === undefined) return undefined;
      if (header !== "fast" && header !== "strong") return { status: 400, message: `${TIER_HEADER} must be "fast" or "strong"`, code: "invalid_tier" };
      if (route.difficulty === undefined) return { status: 400, message: `route "${route.name}" has no tiers; leave out ${TIER_HEADER}`, code: "route_not_tiered" };
      if (!route.difficulty.override) return { status: 403, message: `route "${route.name}" doesn't let callers pick the tier`, code: "tier_override_off" };
      if (key !== undefined && !key.mayChooseTier) return { status: 403, message: `this key may not pick the tier (keys made with --choose-tier may)`, code: "tier_not_allowed" };
      return { tier: header, by: "override" };
    }

    /**
     * /mcp, after the key and its rate: MCP's own rate, the Origin (DNS rebinding), the body size, then
     * the SDK. Refusals here are HTTP errors, before any JSON-RPC is read (ADR 0011, decision 9).
     */
    async function serveMcp(own: Traced & { kind: "chat" | "prompt" | "mcp" }): Promise<void> {
      const settings = mcpConfig as NonNullable<typeof mcpConfig>;
      const endpoint = mcp as McpEndpoint;
      const limit = mcpLimiter.take(key !== undefined ? `key:${key.id}` : `addr:${req.socket.remoteAddress ?? "unknown"}`, settings.callsPerMinute);
      if (!limit.ok) {
        res.setHeader("retry-after", String(limit.retryAfterSeconds));
        return sendError(res, 429, "rate_limit_error", `at most ${settings.callsPerMinute} MCP requests a minute`, undefined, "rate_limited");
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !mcpOrigins.has(origin)) {
        return sendError(res, 403, "permission_error", `origin ${origin.slice(0, 100)} may not call ${MCP_PATH}`, undefined, "origin_not_allowed");
      }
      const raw = await readBody(req);
      if (raw === undefined) return sendError(res, 413, "invalid_request_error", `body is larger than ${MAX_BODY_BYTES} bytes`);
      let payer = payerOf(req);
      if (typeof payer === "string") return sendError(res, 400, "invalid_request_error", payer, undefined, "invalid_payer");
      if (key !== undefined) {
        if (req.headers[TENANT_HEADER] !== undefined && payer.tenant !== key.tenant) {
          return sendError(res, 403, "permission_error", `this key belongs to tenant "${key.tenant}"; ${TENANT_HEADER} can't change that`, undefined, "tenant_mismatch");
        }
        payer = { tenant: key.tenant, feature: payer.feature, keyId: key.id };
      }
      const clientGone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) clientGone.abort();
      });
      const exchange = await endpoint.handle({ req, res, raw, caller: { ...(key !== undefined ? { key } : {}), payer }, requestId, signal: clientGone.signal, span: own.span });
      own.outcome = exchange.outcome;
      if (exchange.route !== undefined) routeName = exchange.route;
      own.span.setAttributes({
        "mcp.protocol.version": typeof req.headers["mcp-protocol-version"] === "string" ? req.headers["mcp-protocol-version"].slice(0, 20) : "none",
        ...(exchange.method !== undefined ? { "mcp.method.name": exchange.method } : {}),
        ...(exchange.tool !== undefined ? { "gen_ai.tool.name": exchange.tool } : {}),
      });
    }

    /** A key limited to some routes learns only about those (checkpoint 2). */
    function unknownRoute(name: string, param: string): void {
      const allowed = key?.routes ?? null;
      const routes = routeNames(config).filter((route) => allowed === null || allowed.includes(route));
      const list = allowed === null ? `configured routes: ${routes.join(", ")}` : `routes this key may use: ${routes.join(", ") || "none"}`;
      sendError(res, 404, "invalid_request_error", `unknown route "${name}"; ${list}`, param, "model_not_found");
    }
  });
  inFlight.set(server, state);
  return server;
}

/** The payer named by the headers, or what's wrong with them. */
function payerOf(req: IncomingMessage): Payer | string {
  const read = (name: string, fallback: string): string | undefined => {
    const value = req.headers[name];
    if (value === undefined) return fallback;
    return typeof value === "string" && PAYER_NAME.test(value) ? value : undefined;
  };
  const tenant = read(TENANT_HEADER, "default");
  const feature = read(FEATURE_HEADER, "unspecified");
  if (tenant === undefined) return `${TENANT_HEADER} must be one name: lower-case letters, digits, _ and -`;
  if (feature === undefined) return `${FEATURE_HEADER} must be one name: lower-case letters, digits, _ and -`;
  return { tenant, feature };
}

export function sendError(
  res: ResponseSink,
  status: number,
  type: string,
  message: string,
  param?: string,
  code?: string,
): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message, type, param: param ?? null, code: code ?? null } }));
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const buffer = part as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return undefined;
    parts.push(buffer);
  }
  return Buffer.concat(parts).toString("utf8");
}
