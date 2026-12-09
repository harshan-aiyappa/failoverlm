/**
 * The gateway's HTTP layer: request ids, size limits, validation, route lookup,
 * who pays, OpenAI-style errors and one log line per request. What happens to
 * a valid chat request is the ChatHandler's job, and to a prompt run the
 * PromptRunHandler's, so this layer can be tested without a provider, and the
 * pipelines without HTTP.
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
  /** Who pays: from the tenant and feature headers until tenant keys arrive (S6). */
  payer: Payer;
  /** Set when the request is a run of a registered prompt (S5): recorded on every ledger row. */
  prompt?: { id: string; version: number };
  res: ResponseSink;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
  log: Logger;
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
}

const CHAT_PATH = "/v1/chat/completions";
const PROMPT_PATH = "/v1/prompts/run";
const MAX_BODY_BYTES = 1_000_000;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** Until S6's tenant keys, a request says who pays. Without the headers it's charged to default / unspecified. */
export const TENANT_HEADER = "x-failoverlm-tenant";
export const FEATURE_HEADER = "x-failoverlm-feature";
const PAYER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function createGatewayServer({ config, chat, log, prompts }: GatewayServerOptions): Server {
  return createServer((req, res) => {
    const started = performance.now();
    const header = req.headers["x-request-id"];
    const requestId = typeof header === "string" && CLIENT_REQUEST_ID.test(header) ? header : randomUUID();
    res.setHeader("x-request-id", requestId);

    const path = new URL(req.url ?? "/", "http://gateway").pathname;
    let routeName: string | undefined;
    res.on("close", () => {
      log("request", {
        requestId,
        method: req.method,
        path,
        route: routeName,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
        completed: res.writableFinished,
      });
    });

    handle().catch((error: unknown) => {
      log("error", { requestId, error: error instanceof Error ? error.name : "unknown" });
      if (!res.headersSent) sendError(res, 500, "server_error", "internal error");
      else res.destroy();
    });

    async function handle(): Promise<void> {
      if (path === "/health") {
        if (req.method !== "GET") return sendError(res, 405, "invalid_request_error", "use GET");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      const kind = path === CHAT_PATH ? "chat" : path === PROMPT_PATH && prompts !== undefined ? "prompt" : undefined;
      if (kind === undefined) return sendError(res, 404, "invalid_request_error", `no route for ${path}`);
      if (req.method !== "POST") return sendError(res, 405, "invalid_request_error", "use POST");

      const raw = await readBody(req);
      if (raw === undefined) return sendError(res, 413, "invalid_request_error", `body is larger than ${MAX_BODY_BYTES} bytes`);
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return sendError(res, 400, "invalid_request_error", "body is not valid JSON");
      }

      let dispatch: (payer: Payer, signal: AbortSignal) => Promise<void>;
      if (kind === "chat") {
        const parsed = parseChatRequest(json);
        if (!parsed.ok) return sendError(res, 400, "invalid_request_error", parsed.message, parsed.param);
        const route = resolveRoute(config, parsed.request.model);
        if (route === undefined) return unknownRoute(parsed.request.model, "model");
        routeName = route.name;
        dispatch = (payer, signal) => chat({ requestId, request: parsed.request, route, payer, res, signal, log });
      } else {
        const parsed = parsePromptRun(json);
        if (!parsed.ok) return sendError(res, 400, "invalid_request_error", parsed.message, parsed.param);
        const { request } = parsed;
        const route = resolveRoute(config, request.route);
        if (route === undefined) return unknownRoute(request.route, "route");
        routeName = route.name;
        const registered = prompts as NonNullable<typeof prompts>;
        const selected = selectPrompt(registered.registry, config.prompts, request.promptId, request.version, registered);
        if (!selected.ok) return sendError(res, 404, "invalid_request_error", selected.message, "prompt", "prompt_not_found");
        dispatch = (payer, signal) =>
          registered.run({
            requestId,
            prompt: selected.prompt,
            selectedBy: selected.selectedBy,
            route,
            variables: request.variables,
            payer,
            res,
            signal,
            log,
          });
      }

      const payer = payerOf(req);
      if (typeof payer === "string") return sendError(res, 400, "invalid_request_error", payer, undefined, "invalid_payer");
      if (config.money !== undefined && !Object.hasOwn(config.money.tenants, payer.tenant)) {
        return sendError(res, 403, "permission_error", `tenant "${payer.tenant}" has no budget configured`, undefined, "unknown_tenant");
      }

      const clientGone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) clientGone.abort();
      });
      await dispatch(payer, clientGone.signal);
    }

    function unknownRoute(name: string, param: string): void {
      sendError(res, 404, "invalid_request_error", `unknown route "${name}"; configured routes: ${routeNames(config).join(", ")}`, param, "model_not_found");
    }
  });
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
