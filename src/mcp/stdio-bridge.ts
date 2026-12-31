/**
 * The stdio bridge (v1.1, slice M3, ADR 0011 decision 15): an MCP client that
 * launches local servers starts `npm run mcp:stdio`, talks JSON-RPC over the
 * process's stdin and stdout, and every message goes on to the gateway's
 * POST /mcp with the tenant key from the environment. The bridge decides
 * nothing: the gateway checks the key, the rates, the tools, the routes and
 * the budget, as for any other client. One enforcement point.
 *
 * MCP's stdio transport: one JSON-RPC message per line, UTF-8, no line breaks
 * inside a message; stdout carries only messages, so everything else (start,
 * errors) goes to stderr through `log`. The key never appears in either.
 *
 * - The headers 2026-07-28 asks for are derived from the message, as an HTTP
 *   client would send them: MCP-Protocol-Version from `_meta`, Mcp-Method,
 *   and Mcp-Name for tools/call. The gateway's SDK checks they agree with the
 *   body, so a message that would fail over HTTP fails here the same way.
 * - A JSON-RPC reply from the gateway, error or not, goes back as it came.
 *   A refusal before any JSON-RPC (401 bad key, 403 tenant or Origin, 413,
 *   429 rate) becomes a JSON-RPC error, -32000, with the HTTP status and code
 *   in `data`, so the client sees why.
 * - notifications/cancelled aborts that request's HTTP call; the gateway
 *   then treats it as a client that left (the call is stopped, its hold
 *   freed), and no reply is written for it, as the spec asks.
 * - Other notifications are forwarded; the gateway answers 202 with no body.
 * - When stdin ends, calls still running finish and their replies are
 *   written; stop() (SIGTERM) aborts them instead.
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export interface StdioBridgeOptions {
  /** The gateway's base URL, e.g. http://127.0.0.1:8080. */
  gatewayUrl: string;
  /** The tenant key, sent as a bearer token. Leave out only for a gateway with keys off. */
  key?: string;
  /** Sent as x-failoverlm-feature: the part of the product these calls are for. */
  feature?: string;
  input: Readable;
  output: Writable;
  /** Lines for the operator (stderr). Never a message, never the key. */
  log: (line: string) => void;
  /** For tests. Default: the global fetch. */
  fetch?: typeof fetch;
}

export interface StdioBridge {
  /** Settles when stdin has ended and every call has finished, or after stop(). */
  done: Promise<void>;
  /** Aborts every call still running and stops reading. */
  stop(): void;
}

/** JSON-RPC's code for an error the server defines: here, a refusal before any JSON-RPC. */
export const GATEWAY_REFUSED = -32000;
const PARSE_ERROR = -32700;

type Id = string | number | null;

interface Message {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: { name?: unknown; requestId?: unknown; _meta?: Record<string, unknown> };
}

/** Header values must be visible ASCII; anything else is left out, and the gateway refuses the message as it would over HTTP. */
const HEADER_SAFE = /^[\x21-\x7e]{1,200}$/;

export function startStdioBridge({ gatewayUrl, key, feature, input, output, log, fetch: fetchImpl = fetch }: StdioBridgeOptions): StdioBridge {
  const endpoint = new URL("/mcp", gatewayUrl).toString();
  /** Calls in flight, by JSON-RPC id (as JSON, so 1 and "1" stay apart). */
  const running = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();
  let stopped = false;

  const write = (message: unknown) => {
    if (!stopped) output.write(`${JSON.stringify(message)}\n`);
  };
  const fail = (id: Id, code: number, message: string, data?: Record<string, unknown>) =>
    write({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

  const headersFor = (message: Message): Record<string, string> => {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (key !== undefined) headers.authorization = `Bearer ${key}`;
    if (feature !== undefined) headers["x-failoverlm-feature"] = feature;
    const version = message.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
    if (typeof version === "string" && HEADER_SAFE.test(version)) headers["mcp-protocol-version"] = version;
    if (typeof message.method === "string" && HEADER_SAFE.test(message.method)) headers["mcp-method"] = message.method;
    const name = message.params?.name;
    if (message.method === "tools/call" && typeof name === "string" && HEADER_SAFE.test(name)) headers["mcp-name"] = name;
    return headers;
  };

  const forward = async (line: string, message: Message, id: Id | undefined) => {
    const controller = new AbortController();
    const slot = id === undefined ? undefined : JSON.stringify(id);
    if (slot !== undefined) running.set(slot, controller);
    try {
      const res = await fetchImpl(endpoint, { method: "POST", headers: headersFor(message), body: line, signal: controller.signal });
      const text = await res.text();
      // A notification gets no reply, whatever the gateway said.
      if (id === undefined) return;
      const replies = jsonRpcReplies(res.headers.get("content-type") ?? "", text);
      if (replies.length > 0) {
        for (const reply of replies) write(reply);
        return;
      }
      const error = gatewayError(text);
      fail(id, GATEWAY_REFUSED, error.message ?? `the gateway answered HTTP ${res.status}`, { status: res.status, ...(error.code !== undefined ? { code: error.code } : {}) });
    } catch (error) {
      // Cancelled by the client or by stop(): no reply.
      if (controller.signal.aborted) return;
      log(`failoverlm mcp bridge: the gateway at ${endpoint} is unreachable (${error instanceof Error ? error.message : "unknown error"})`);
      if (id !== undefined) fail(id, GATEWAY_REFUSED, `the gateway at ${endpoint} is unreachable`, { status: 0, code: "gateway_unreachable" });
    } finally {
      if (slot !== undefined && running.get(slot) === controller) running.delete(slot);
    }
  };

  const handle = (line: string) => {
    if (line.trim() === "") return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      fail(null, PARSE_ERROR, "Parse error: each line must be one JSON-RPC message");
      return;
    }
    const single = typeof message === "object" && message !== null && !Array.isArray(message);
    // A cancellation stays here: it aborts the call, and the gateway sees a client that left.
    if (single && message.method === "notifications/cancelled" && message.id === undefined) {
      const requestId = message.params?.requestId;
      if (isId(requestId)) running.get(JSON.stringify(requestId))?.abort();
      return;
    }
    // Everything else is the gateway's to judge. A request is answered with its id; a notification (a
    // method, no id) not at all; anything else (a batch, a message with neither) with id null.
    let replyTo: Id | undefined = null;
    if (single && message.id !== undefined) replyTo = isId(message.id) ? message.id : null;
    else if (single && message.method !== undefined) replyTo = undefined;
    const task = forward(line, single ? message : {}, replyTo);
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };

  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", handle);
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  lines.on("close", () => {
    void Promise.allSettled([...pending]).then(() => finish());
  });

  return {
    done,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const controller of running.values()) controller.abort();
      running.clear();
      lines.close();
      finish();
    },
  };
}

const isId = (value: unknown): value is string | number => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

/** The JSON-RPC messages in a reply body: one JSON message, or the data lines of an event stream. */
function jsonRpcReplies(contentType: string, text: string): unknown[] {
  const parse = (data: string): unknown => {
    try {
      const value = JSON.parse(data) as { jsonrpc?: unknown };
      return typeof value === "object" && value !== null && value.jsonrpc === "2.0" ? value : undefined;
    } catch {
      return undefined;
    }
  };
  if (contentType.includes("text/event-stream")) {
    return text
      .split(/\r?\n\r?\n/)
      .map((event) =>
        event
          .split(/\r?\n/)
          .filter((field) => field.startsWith("data:"))
          .map((field) => field.slice(5).trimStart())
          .join("\n"),
      )
      .filter((data) => data !== "")
      .map(parse)
      .filter((value) => value !== undefined);
  }
  const value = parse(text);
  return value === undefined ? [] : [value];
}

/** The gateway's own error body ({ error: { message, code } }), as far as it can be read. */
function gatewayError(text: string): { message?: string; code?: string } {
  try {
    const error = (JSON.parse(text) as { error?: { message?: unknown; code?: unknown } }).error;
    return {
      ...(typeof error?.message === "string" ? { message: error.message.slice(0, 500) } : {}),
      ...(typeof error?.code === "string" ? { code: error.code } : {}),
    };
  } catch {
    return {};
  }
}
