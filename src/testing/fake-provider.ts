/**
 * A fake LLM provider that speaks the OpenAI-compatible chat completions API.
 *
 * Each request follows a scenario: how long until the first token, how fast the
 * tokens come, and how (or whether) the answer breaks. Every failure FailoverLM
 * has to survive can be produced on demand, in milliseconds, with no network and
 * no API key. Real providers are still tested, but against recorded fixtures
 * (see test/stream-contract.test.ts), not in the main test run.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

/** How a stream breaks once `failAfterTokens` tokens have been sent. */
export type FailMode =
  /** An error object inside the stream, after the 200 (OpenRouter does this). */
  | "error-event"
  /** The body ends cleanly with no finish_reason and no [DONE]. */
  | "end-early"
  /** The TCP connection is reset. */
  | "reset"
  /** Nothing more is sent and the connection stays open. */
  | "stall";

export type FinishReason = "stop" | "length" | "content_filter";

export interface Scenario {
  /** The answer. Default: "The quick brown fox jumps over the lazy dog." (10 tokens). */
  text?: string;
  /** Reply with this HTTP status and an error body instead of an answer. */
  status?: number;
  /** Retry-After header, in seconds, sent with an error status. */
  retryAfterSeconds?: number;
  /** Delay before the first token (or before the error status). */
  firstTokenDelayMs?: number;
  /** Delay between tokens. */
  tokenDelayMs?: number;
  /** While the first token is pending, send an SSE comment this often. Headers go out at once. */
  keepAliveEveryMs?: number;
  /** Break the answer after this many tokens. 0 breaks it before the first token. */
  failAfterTokens?: number;
  /** How it breaks. Default "error-event". Setting only failMode breaks before the first token. */
  failMode?: FailMode;
  /** finish_reason on the last chunk. Default "stop". */
  finishReason?: FinishReason;
  /** Leave usage out even when the request asks for it, as some providers do. */
  omitUsage?: boolean;
  /**
   * Behave like a model that can continue a partial answer: if the request's
   * assistant message (the last message, or the one before a closing user
   * message) is the start of `text`, send only the rest of `text`.
   */
  continues?: boolean;
}

export interface ChatMessage {
  role: string;
  content?: unknown;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  [field: string]: unknown;
}

export interface RecordedRequest {
  model: string;
  stream: boolean;
  body: ChatRequest;
  headers: IncomingHttpHeaders;
  scenario: Scenario;
}

export interface FakeProviderOptions {
  /** Default 127.0.0.1. */
  host?: string;
  /** Default 0: any free port. */
  port?: number;
  /** Used when a model has no scripted scenario left. Default: the plain happy path. */
  defaultScenario?: Scenario;
}

export interface FakeProvider {
  /** Base URL for an OpenAI-compatible client, ending in /v1. */
  readonly baseUrl: string;
  /** Every chat request received, oldest first. */
  readonly requests: readonly RecordedRequest[];
  /** Queue scenarios for a model. Each request for that model takes the next one. */
  script(model: string, ...scenarios: Scenario[]): void;
  /** Forget scripted scenarios and recorded requests. */
  reset(): void;
  /** Stop the server and cut every open connection, stalled ones included. */
  close(): Promise<void>;
}

export const DEFAULT_TEXT = "The quick brown fox jumps over the lazy dog.";

/** Header that picks a scenario per request, for manual runs: x-fake-scenario: {"failAfterTokens":3,"failMode":"reset"} */
export const SCENARIO_HEADER = "x-fake-scenario";

const FAIL_MODES: readonly string[] = ["error-event", "end-early", "reset", "stall"];
const FINISH_REASONS: readonly string[] = ["stop", "length", "content_filter"];
const SCENARIO_FIELDS = new Map<string, "string" | "number" | "boolean">([
  ["text", "string"],
  ["status", "number"],
  ["retryAfterSeconds", "number"],
  ["firstTokenDelayMs", "number"],
  ["tokenDelayMs", "number"],
  ["keepAliveEveryMs", "number"],
  ["failAfterTokens", "number"],
  ["failMode", "string"],
  ["finishReason", "string"],
  ["omitUsage", "boolean"],
  ["continues", "boolean"],
]);

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
};

const MAX_BODY_BYTES = 1_000_000;

/**
 * Splits text into stream chunks: a word or one punctuation mark, with any
 * whitespace in front of it, as the real fixture does (" Hello", " there", "!").
 * Joining the chunks gives back the text exactly. This is not a real tokenizer;
 * counts are only roughly like a BPE model's, and lower for Hindi or Kannada.
 */
export function tokenize(text: string): string[] {
  return text.match(/\s*[\p{L}\p{M}\p{N}_']+|\s*[^\s\p{L}\p{M}\p{N}_']|\s+$/gu) ?? [];
}

/** Returns a reason the value is not a valid scenario, or undefined if it is. */
export function scenarioProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "scenario must be a JSON object";
  for (const [field, fieldValue] of Object.entries(value)) {
    const expected = SCENARIO_FIELDS.get(field);
    if (expected === undefined) return `unknown scenario field "${field}"`;
    if (typeof fieldValue !== expected) return `scenario field "${field}" must be a ${expected}`;
    if (expected === "number" && !(Number.isInteger(fieldValue) && (fieldValue as number) >= 0)) {
      return `scenario field "${field}" must be a whole number, 0 or more`;
    }
  }
  if (value.status !== undefined && (Number(value.status) < 200 || Number(value.status) > 599)) {
    return "scenario field \"status\" must be an HTTP status (200-599)";
  }
  if (value.failMode !== undefined && !FAIL_MODES.includes(String(value.failMode))) {
    return `scenario field "failMode" must be one of ${FAIL_MODES.join(", ")}`;
  }
  if (value.finishReason !== undefined && !FINISH_REASONS.includes(String(value.finishReason))) {
    return `scenario field "finishReason" must be one of ${FINISH_REASONS.join(", ")}`;
  }
  return undefined;
}

export async function startFakeProvider(options: FakeProviderOptions = {}): Promise<FakeProvider> {
  const defaultScenario = options.defaultScenario ?? {};
  const defaultProblem = scenarioProblem(defaultScenario);
  if (defaultProblem !== undefined) throw new TypeError(`defaultScenario: ${defaultProblem}`);

  const queues = new Map<string, Scenario[]>();
  const requests: RecordedRequest[] = [];
  const shutdown = new AbortController();
  let nextId = 1;

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (isAbort(error)) {
        res.destroy(); // the client left or the server is closing
        return;
      }
      if (!res.headersSent) sendError(res, 500, `fake provider bug: ${String(error)}`);
      else res.destroy();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? "/", "http://fake").pathname;
    if (req.method !== "POST" || path !== "/v1/chat/completions") {
      sendError(res, 404, `no route for ${req.method ?? "?"} ${path}`);
      return;
    }

    const raw = await readBody(req);
    if (raw === undefined) {
      sendError(res, 413, `body is larger than ${MAX_BODY_BYTES} bytes`);
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      sendError(res, 400, "body is not valid JSON");
      return;
    }
    const body = parseChatRequest(json);
    if (typeof body === "string") {
      sendError(res, 400, body);
      return;
    }

    let scenario: Scenario;
    const header = req.headers[SCENARIO_HEADER];
    if (typeof header === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(header);
      } catch {
        sendError(res, 400, `${SCENARIO_HEADER} is not valid JSON`);
        return;
      }
      const problem = scenarioProblem(parsed);
      if (problem !== undefined) {
        sendError(res, 400, `${SCENARIO_HEADER}: ${problem}`);
        return;
      }
      scenario = parsed as Scenario;
    } else {
      scenario = queues.get(body.model)?.shift() ?? defaultScenario;
    }

    const stream = body.stream === true;
    requests.push({ model: body.model, stream, body, headers: req.headers, scenario });

    // Stop working on this request when the client goes away or the server closes.
    const clientGone = new AbortController();
    res.on("close", () => clientGone.abort());
    const signal = AbortSignal.any([clientGone.signal, shutdown.signal]);

    const reply: Reply = {
      req,
      res,
      body,
      scenario,
      signal,
      id: `chatcmpl-fake-${nextId++}`,
      created: Math.floor(Date.now() / 1000),
      ...withinMaxTokens(tokenize(answerText(scenario, body)), body.max_tokens),
    };

    if (scenario.status !== undefined && scenario.status !== 200) {
      await sleep(scenario.firstTokenDelayMs ?? 0, undefined, { signal });
      sendError(res, scenario.status, `scripted error ${scenario.status}`, scenario.retryAfterSeconds);
      return;
    }

    if (stream) await streamAnswer(reply);
    else await answerOnce(reply);
  }

  server.listen(options.port ?? 0, options.host ?? "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  const host = address.family === "IPv6" ? `[${address.address}]` : address.address;

  return {
    baseUrl: `http://${host}:${address.port}/v1`,
    requests,
    script(model, ...scenarios) {
      for (const scenario of scenarios) {
        const problem = scenarioProblem(scenario);
        if (problem !== undefined) throw new TypeError(`script(${model}): ${problem}`);
      }
      const queue = queues.get(model) ?? [];
      queue.push(...scenarios);
      queues.set(model, queue);
    },
    reset() {
      queues.clear();
      requests.length = 0;
    },
    async close() {
      shutdown.abort();
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      server.closeAllConnections();
      await closed;
    },
  };
}

interface Reply {
  req: IncomingMessage;
  res: ServerResponse;
  body: ChatRequest;
  scenario: Scenario;
  signal: AbortSignal;
  id: string;
  created: number;
  tokens: string[];
  /** The answer was cut at the request's max_tokens, as a real provider does. */
  cutAtMaxTokens: boolean;
}

async function streamAnswer(reply: Reply): Promise<void> {
  const { res, body, scenario, signal, tokens } = reply;
  const write = (text: string): void => {
    if (!res.writableEnded && !res.destroyed) res.write(text);
  };
  const chunk = (choices: unknown[], extra: Record<string, unknown> = {}): string =>
    `data: ${JSON.stringify({
      id: reply.id,
      object: "chat.completion.chunk",
      created: reply.created,
      model: body.model,
      choices,
      ...extra,
    })}\n\n`;
  const sendHeaders = (): void => {
    if (res.headersSent) return;
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders();
  };

  // Time to first token. Without keep-alives the headers wait for the first
  // token too, so a client cannot tell "slow" from "stuck" until it arrives.
  const firstTokenDelay = scenario.firstTokenDelayMs ?? 0;
  const keepAliveEvery = scenario.keepAliveEveryMs ?? 0;
  if (keepAliveEvery > 0) {
    sendHeaders();
    for (let waited = 0; waited < firstTokenDelay; ) {
      write(": FAKE PROCESSING\n\n");
      const step = Math.min(keepAliveEvery, firstTokenDelay - waited);
      await sleep(step, undefined, { signal });
      waited += step;
    }
  } else {
    await sleep(firstTokenDelay, undefined, { signal });
  }
  sendHeaders();

  const failAfter = failurePoint(scenario);
  const sendCount = failAfter === undefined ? tokens.length : Math.min(failAfter, tokens.length);
  for (let i = 0; i < sendCount; i++) {
    if (i > 0) await sleep(scenario.tokenDelayMs ?? 0, undefined, { signal });
    const delta = i === 0 ? { role: "assistant", content: tokens[i] } : { content: tokens[i] };
    write(chunk([{ index: 0, delta, finish_reason: null }]));
  }

  if (failAfter !== undefined) {
    // A break part way comes when the next token would have: one token gap after the last.
    if (sendCount > 0) await sleep(scenario.tokenDelayMs ?? 0, undefined, { signal });
    switch (scenario.failMode ?? "error-event") {
      case "error-event":
        // OpenRouter's documented shape for an error after the stream started.
        write(
          chunk([{ index: 0, delta: { content: "" }, finish_reason: "error" }], {
            error: { code: "server_error", message: "Provider disconnected unexpectedly" },
          }),
        );
        res.end();
        return;
      case "end-early":
        res.end();
        return;
      case "reset":
        reply.req.socket.resetAndDestroy();
        return;
      case "stall":
        await waitForAbort(signal);
        res.destroy();
        return;
    }
  }

  write(chunk([{ index: 0, delta: {}, finish_reason: reply.cutAtMaxTokens ? "length" : (scenario.finishReason ?? "stop") }]));
  if (body.stream_options?.include_usage === true && scenario.omitUsage !== true) {
    write(chunk([], { usage: usage(body, tokens.length) }));
  }
  write("data: [DONE]\n\n");
  res.end();
}

async function answerOnce(reply: Reply): Promise<void> {
  const { res, body, scenario, signal, tokens } = reply;
  const failAfter = failurePoint(scenario);
  const produced = failAfter === undefined ? tokens.length : Math.min(failAfter, tokens.length);
  const tokenDelay = scenario.tokenDelayMs ?? 0;
  await sleep((scenario.firstTokenDelayMs ?? 0) + tokenDelay * Math.max(0, produced - 1), undefined, { signal });

  if (failAfter !== undefined) {
    switch (scenario.failMode ?? "error-event") {
      case "reset":
        reply.req.socket.resetAndDestroy();
        return;
      case "stall":
        await waitForAbort(signal);
        res.destroy();
        return;
      default:
        // Without a stream there is no partial answer to send: the client gets an error.
        sendError(res, 502, "Provider disconnected unexpectedly");
        return;
    }
  }

  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: reply.id,
      object: "chat.completion",
      created: reply.created,
      model: body.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: tokens.join("") },
          finish_reason: reply.cutAtMaxTokens ? "length" : (scenario.finishReason ?? "stop"),
        },
      ],
      usage: usage(body, tokens.length),
    }),
  );
}

/** The text to send: all of it, or, for a scenario that continues, what's left after the partial answer it was given. */
function answerText(scenario: Scenario, body: ChatRequest): string {
  const text = scenario.text ?? DEFAULT_TEXT;
  if (scenario.continues !== true) return text;
  const messages = body.messages;
  const last = messages.at(-1);
  const partial = last?.role === "assistant" ? last : last?.role === "user" && messages.at(-2)?.role === "assistant" ? messages.at(-2) : undefined;
  const seen = typeof partial?.content === "string" ? partial.content : "";
  return seen !== "" && text.startsWith(seen) ? text.slice(seen.length) : text;
}

/** A real provider never sends more than max_tokens: it stops there with finish_reason "length". */
function withinMaxTokens(tokens: string[], maxTokens: unknown): { tokens: string[]; cutAtMaxTokens: boolean } {
  if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1 || tokens.length <= maxTokens) {
    return { tokens, cutAtMaxTokens: false };
  }
  return { tokens: tokens.slice(0, maxTokens), cutAtMaxTokens: true };
}

function failurePoint(scenario: Scenario): number | undefined {
  if (scenario.failAfterTokens !== undefined) return scenario.failAfterTokens;
  return scenario.failMode === undefined ? undefined : 0;
}

/** Deterministic, roughly 4 characters per prompt token. */
function usage(body: ChatRequest, completionTokens: number) {
  let chars = 0;
  for (const message of body.messages) {
    chars += typeof message.content === "string" ? message.content.length : JSON.stringify(message.content ?? "").length;
  }
  const promptTokens = Math.max(1, Math.ceil(chars / 4));
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

function parseChatRequest(value: unknown): ChatRequest | string {
  if (!isRecord(value)) return "body must be a JSON object";
  if (typeof value.model !== "string" || value.model === "") return "model is required";
  if (!Array.isArray(value.messages) || value.messages.length === 0) {
    return "messages must be a non-empty array";
  }
  for (const message of value.messages) {
    if (!isRecord(message) || typeof message.role !== "string") return "each message needs a role";
  }
  if (value.stream !== undefined && typeof value.stream !== "boolean") return "stream must be true or false";
  return value as ChatRequest;
}

function sendError(res: ServerResponse, status: number, message: string, retryAfterSeconds?: number): void {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (retryAfterSeconds !== undefined) headers["retry-after"] = String(retryAfterSeconds);
  res.writeHead(status, headers);
  res.end(JSON.stringify({ error: { message, type: errorType(status), code: status } }));
}

function errorType(status: number): string {
  if (status === 401 || status === 403) return "authentication_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "server_error";
  return "invalid_request_error";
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

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (!signal.aborted) await once(signal, "abort");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
