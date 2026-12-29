/**
 * POST /mcp: FailoverLM as an MCP server (v1.1, ADR 0011), protocol revision
 * 2026-07-28 only, stateless: every request builds a fresh server holding
 * just the tools its caller may see.
 *
 * The gateway's server checks the key, the rates, the Origin and the body
 * size first (src/api/server.ts); only then does a request reach here. The
 * official SDK (@modelcontextprotocol/server, decision 2) does the protocol:
 * the version envelope in `_meta`, the MCP-Protocol-Version, Mcp-Method and
 * Mcp-Name headers that must agree with the body, JSON-RPC errors, and the
 * tools' input and output schemas. 2025-era requests (`initialize`, no
 * envelope) are refused with the versions this endpoint speaks.
 *
 * Replies are single JSON bodies (no tool streams; decision 5), so the whole
 * reply is read here before it is sent, and the request's outcome for the
 * SLI comes from it, or from `ask`, which knows it exactly: only tools/call
 * counts (ADR 0011, Consequences).
 *
 * A `traceparent` in the request's `_meta` (SEP-414) is recorded as a link on
 * the request's span, not as its parent: the caller's trace and ours point at
 * each other, but a caller can't choose our trace id or force our sampling,
 * which is why an incoming traceparent isn't trusted anywhere else (ADR 0007,
 * decision 9).
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { AuthInfo, McpHttpHandler, SdkLogger } from "@modelcontextprotocol/server";
import { trace } from "@opentelemetry/api";
import type { IncomingMessage } from "node:http";
import type { ChatHandler, ResponseSink } from "../api/server.ts";
import type { GatewayConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import type { Money } from "../money/money.ts";
import type { Span } from "../telemetry.ts";
import { ask } from "./ask.ts";
import type { AskCall } from "./ask.ts";
import { lockProblems, toolDefinitionHashes } from "./lock.ts";
import { budgetStatus, listRoutes, registerTools, visibleTools } from "./tools.ts";
import type { Caller } from "./tools.ts";

export const MCP_PROTOCOL_VERSION = "2026-07-28";
export const SERVER_INFO = { name: "failoverlm", version: "1.1.0" } as const;
/** The SLI outcome of MCP requests other than tools/call: listing and discovery are housekeeping, not service. */
export const MCP_HOUSEKEEPING = "mcp_housekeeping";

/** What one exchange was, for the span, the log and the SLI. */
export interface McpExchange {
  method?: string;
  tool?: string;
  /** The route a tool used (ask), for the request log and the request counters. */
  route?: string;
  outcome: string;
}

/** One /mcp request after the gateway's own checks. */
export interface McpRequest {
  req: IncomingMessage;
  res: ResponseSink;
  raw: string;
  caller: Caller;
  requestId: string;
  /** Aborts when the client disconnects: cancels an ask. */
  signal: AbortSignal;
  /** The request's root span. */
  span: Span;
}

export interface McpEndpoint {
  handle(request: McpRequest): Promise<McpExchange>;
  close(): Promise<void>;
}

export interface McpEndpointOptions {
  config: GatewayConfig;
  /** The chat handler the HTTP API uses: ask calls it in process. */
  chat: ChatHandler;
  money?: Money;
  log: Logger;
  /** tools.lock.json, parsed: the hash of every tool definition a client may see. */
  lock: Readonly<Record<string, string>>;
  /** The largest body /mcp accepts; the server has already enforced it. */
  maxBodyBytes: number;
}

export class McpLockError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`tool definitions don't match tools.lock.json:\n- ${problems.join("\n- ")}`);
    this.name = "McpLockError";
    this.problems = problems;
  }
}

/** Headers that describe this hop, not the request: not carried into the SDK's Request. */
const HOP_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "expect"]);

/** Builds the endpoint. Throws McpLockError if a tool definition changed without a reviewed lock update (decision 8). */
export async function createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes }: McpEndpointOptions): Promise<McpEndpoint> {
  const problems = lockProblems(await toolDefinitionHashes(), lock);
  if (problems.length > 0) throw new McpLockError(problems);

  // SDK diagnostics go to the gateway's log, never to stdout.
  const logger: SdkLogger = { warn: (...args: unknown[]) => log("mcp_sdk", { level: "warn", message: String(args[0]).slice(0, 200) }) };
  const handler: McpHttpHandler = createMcpHandler(
    (context) => {
      const call = (context.authInfo?.extra as { call?: AskCall } | undefined)?.call;
      if (call === undefined) throw new Error("an MCP request reached the SDK without a caller");
      const { caller } = call;
      // A fixed tool list, so nothing changes under a client: no list-changed notifications to offer.
      const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false } }, logger });
      registerTools(server, visibleTools(config, caller), {
        list_routes: async () => listRoutes(config, caller),
        budget_status: () => budgetStatus(money, caller),
        ask: (args) => ask(args, call, { config, chat, log }),
      });
      return server;
    },
    {
      legacy: "reject",
      responseMode: "json",
      maxRequestBodySize: maxBodyBytes,
      logger,
      // Refused requests are answered by the SDK; this only reports them. Messages name methods and tools, never content.
      onerror: (error) => log("mcp_refused", { error: error.message.slice(0, 200) }),
    },
  );

  return {
    async handle({ req, res, raw, caller, requestId, signal, span }) {
      const { method, tool, traceparent } = describe(raw);
      const link = linkedContext(traceparent);
      if (link !== undefined) span.addLink({ context: link, attributes: { "failoverlm.link": "mcp_caller" } });
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || HOP_HEADERS.has(name)) continue;
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      // No abort signal for the SDK: a client that leaves cancels the tool through `call.signal`, and the
      // tool still returns, so the SDK finishes normally; its reply is then dropped (below).
      const request = new Request("http://failoverlm/mcp", { method: "POST", headers, body: raw });
      const call: AskCall = { caller, requestId, signal, span, report: {} };
      // The key's secret never goes in: only its prefix, as a label.
      const authInfo: AuthInfo = { token: caller.key?.prefix ?? "keys-off", clientId: caller.key?.id ?? "local", scopes: [], extra: { call } };
      const response = await handler.fetch(request, { authInfo });
      const body = await response.text();
      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        out[name] = value;
      });
      // Nothing is written for a client that left, as on the HTTP API: the request then counts as abandoned.
      if (!signal.aborted) {
        res.writeHead(response.status, out);
        res.end(body);
      }
      // A tool that ran and knows better (ask) has said; otherwise the reply says.
      const reported = response.status === 200 ? call.report : {};
      return {
        ...(method !== undefined ? { method } : {}),
        ...(tool !== undefined ? { tool } : {}),
        ...(reported.route !== undefined ? { route: reported.route } : {}),
        outcome: reported.outcome ?? outcomeOf(method, response.status, body),
      };
    },
    close: () => handler.close(),
  };
}

/** The method, tool and caller's traceparent a body names, if it's one JSON-RPC message. Only for labels: the SDK decides what's valid. */
function describe(raw: string): { method?: string; tool?: string; traceparent?: string } {
  try {
    const message = JSON.parse(raw) as { method?: unknown; params?: { name?: unknown; _meta?: { traceparent?: unknown } } };
    const method = typeof message.method === "string" && message.method.length <= 100 ? message.method : undefined;
    const tool = method === "tools/call" && typeof message.params?.name === "string" && message.params.name.length <= 100 ? message.params.name : undefined;
    const traceparent = typeof message.params?._meta?.traceparent === "string" ? message.params._meta.traceparent : undefined;
    return { ...(method !== undefined ? { method } : {}), ...(tool !== undefined ? { tool } : {}), ...(traceparent !== undefined ? { traceparent } : {}) };
  } catch {
    return {};
  }
}

/** W3C traceparent, version 00: version-traceid-spanid-flags, lower-case hex. */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** The caller's span, read from a traceparent, if it is a valid one (all-zero ids aren't). */
function linkedContext(traceparent: string | undefined) {
  const match = traceparent === undefined ? null : TRACEPARENT.exec(traceparent);
  if (match === null) return undefined;
  const [, traceId = "", spanId = "", flags = "00"] = match;
  const context = { traceId, spanId, traceFlags: Number.parseInt(flags, 16), isRemote: true };
  return trace.isSpanContextValid(context) ? context : undefined;
}

/**
 * The SLI outcome. A refused request (4xx) is the caller's, as on the HTTP API; a tools/call answered with
 * a JSON-RPC error (an unknown tool) or a refused argument is too. A tool's own refusal carries its code
 * (budget_store_unavailable is bad, as a 503 would be). Anything else but tools/call is housekeeping.
 */
function outcomeOf(method: string | undefined, status: number, body: string): string {
  if (status === 404) return "not_found";
  if (status >= 400 && status < 500) return "invalid_request";
  if (status >= 500) return "server_error";
  if (method !== "tools/call") return MCP_HOUSEKEEPING;
  try {
    const reply = JSON.parse(body) as { error?: unknown; result?: { isError?: boolean; content?: { text?: string }[] } };
    if (reply.error !== undefined) return "invalid_request";
    if (reply.result?.isError !== true) return "ok";
    const text = reply.result.content?.[0]?.text ?? "";
    const code = (JSON.parse(text.startsWith("{") ? text : "{}") as { error?: { code?: unknown } }).error?.code;
    // The SDK's own input-validation refusals are plain text: a bad argument is the caller's mistake.
    return typeof code === "string" ? code : "invalid_request";
  } catch {
    return "server_error";
  }
}
