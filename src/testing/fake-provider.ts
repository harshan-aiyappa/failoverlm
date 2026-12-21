/**
 * A fake LLM provider that speaks the OpenAI-compatible chat completions API,
 * and Google's Gemini API (streamGenerateContent) on /v1beta, so every failure
 * below can be produced in either dialect.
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

/**
 * Usage counts no bill can use: null, numbers sent as text, a negative or fractional prompt count,
 * no input and output counts at all (only a total), or a prompt count past 2^53 − 1.
 */
export type BadUsage = "null" | "text" | "negative" | "fraction" | "missing" | "huge";
export const BAD_USAGE: readonly BadUsage[] = ["null", "text", "negative", "fraction", "missing", "huge"];

/**
 * Whose limit a 429 says it is, in OpenRouter's shapes: "account" is its own limit on the key
 * (X-RateLimit-* headers, as documented), "upstream" is the limit of the company serving one model,
 * passed on (the body of a real one, 15 Dec 2026).
 */
export type RateLimitSource = "account" | "upstream";
const RATE_LIMIT_SOURCES: readonly string[] = ["account", "upstream"];

export interface Scenario {
  /** The answer. Default: "The quick brown fox jumps over the lazy dog." (10 tokens). */
  text?: string;
  /** Reply with this HTTP status and an error body instead of an answer. */
  status?: number;
  /** Retry-After header, in seconds, sent with an error status. */
  retryAfterSeconds?: number;
  /** With status 429 in the OpenAI dialect: send it the way OpenRouter does. Default: a plain 429 that doesn't say. */
  rateLimit?: RateLimitSource;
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
  /** Send usage whose counts can't be trusted, in either dialect: the gateway must never bill from them. */
  badUsage?: BadUsage;
  /**
   * Hidden reasoning tokens billed as output: added to completion_tokens (OpenAI counts reasoning
   * there) or sent as thoughtsTokenCount (Gemini counts it apart). Never part of the text. They
   * count inside the request's max_tokens, as both APIs document: thinking is cut at max_tokens, and
   * the answer gets what's left (checkpoint 2).
   */
  thoughtTokens?: number;
  /** A provider that doesn't hold thinking to max_tokens: thoughts come on top of a full answer (the overrun case). */
  thoughtsBeyondMaxTokens?: boolean;
  /**
   * Send a thinking chunk this often while waiting (before the first token and between tokens):
   * delta.reasoning in the OpenAI dialect, a `thought: true` part in Gemini's. Its text is never the answer.
   */
  thinkingEveryMs?: number;
  /**
   * With an error status in the Gemini dialect: the ErrorInfo reason in the body's details, as Google
   * sends it. "API_KEY_INVALID" with status 400 is what a bad key gets (checked 11 Dec 2026).
   */
  errorReason?: string;
  /**
   * With an error status in the Gemini dialect: the wait in the body, as Google sends it (a RetryInfo
   * detail), e.g. "77186s". Sent as written, so a malformed one can be staged too.
   */
  retryDelay?: string;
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

export type FakeDialect = "openai" | "gemini";

export interface RecordedRequest {
  model: string;
  stream: boolean;
  /** Which API the request came in on. */
  dialect: FakeDialect;
  /** The request in the OpenAI shape (a Gemini request translated, for checks that work on both). */
  body: ChatRequest;
  /** The body exactly as it arrived. */
  raw: unknown;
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
  /** Base URL for a Gemini client, ending in /v1beta. */
  readonly geminiBaseUrl: string;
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
  ["rateLimit", "string"],
  ["firstTokenDelayMs", "number"],
  ["tokenDelayMs", "number"],
  ["keepAliveEveryMs", "number"],
  ["failAfterTokens", "number"],
  ["failMode", "string"],
  ["finishReason", "string"],
  ["omitUsage", "boolean"],
  ["badUsage", "string"],
  ["thoughtTokens", "number"],
  ["thoughtsBeyondMaxTokens", "boolean"],
  ["thinkingEveryMs", "number"],
  ["errorReason", "string"],
  ["retryDelay", "string"],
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
  if (value.badUsage !== undefined && !(BAD_USAGE as readonly string[]).includes(String(value.badUsage))) {
    return `scenario field "badUsage" must be one of ${BAD_USAGE.join(", ")}`;
  }
  if (value.rateLimit !== undefined && !RATE_LIMIT_SOURCES.includes(String(value.rateLimit))) {
    return `scenario field "rateLimit" must be one of ${RATE_LIMIT_SOURCES.join(", ")}`;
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
    const geminiModel = GEMINI_STREAM_PATH.exec(path)?.[1];
    const dialect: FakeDialect = geminiModel === undefined ? "openai" : "gemini";
    if (req.method !== "POST" || (path !== "/v1/chat/completions" && geminiModel === undefined)) {
      sendError(res, 404, `no route for ${req.method ?? "?"} ${path}`, undefined, path.startsWith("/v1beta/") ? "gemini" : "openai");
      return;
    }
    const fail = (status: number, message: string) => sendError(res, status, message, undefined, dialect);

    const raw = await readBody(req);
    if (raw === undefined) {
      fail(413, `body is larger than ${MAX_BODY_BYTES} bytes`);
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      fail(400, "body is not valid JSON");
      return;
    }
    const body = geminiModel === undefined ? parseChatRequest(json) : parseGeminiRequest(json, decodeURIComponent(geminiModel));
    if (typeof body === "string") {
      fail(400, body);
      return;
    }

    let scenario: Scenario;
    const header = req.headers[SCENARIO_HEADER];
    if (typeof header === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(header);
      } catch {
        fail(400, `${SCENARIO_HEADER} is not valid JSON`);
        return;
      }
      const problem = scenarioProblem(parsed);
      if (problem !== undefined) {
        fail(400, `${SCENARIO_HEADER}: ${problem}`);
        return;
      }
      scenario = parsed as Scenario;
    } else {
      scenario = queues.get(body.model)?.shift() ?? defaultScenario;
    }

    const stream = body.stream === true;
    requests.push({ model: body.model, stream, dialect, body, raw: json, headers: req.headers, scenario });

    // Stop working on this request when the client goes away or the server closes.
    const clientGone = new AbortController();
    res.on("close", () => clientGone.abort());
    const signal = AbortSignal.any([clientGone.signal, shutdown.signal]);

    const reply: Reply = {
      req,
      res,
      dialect,
      body,
      scenario,
      signal,
      id: `chatcmpl-fake-${nextId++}`,
      created: Math.floor(Date.now() / 1000),
      ...withinMaxTokens(tokenize(answerText(scenario, body)), body.max_tokens, scenario),
    };

    if (scenario.status !== undefined && scenario.status !== 200) {
      await sleep(scenario.firstTokenDelayMs ?? 0, undefined, { signal });
      if (scenario.status === 429 && scenario.rateLimit !== undefined && dialect === "openai") {
        sendOpenRouterLimit(res, body.model, scenario.rateLimit, scenario.retryAfterSeconds);
        return;
      }
      sendError(res, scenario.status, `scripted error ${scenario.status}`, scenario.retryAfterSeconds, dialect, scenario.errorReason, scenario.retryDelay);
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
    geminiBaseUrl: `http://${host}:${address.port}/v1beta`,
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
  dialect: FakeDialect;
  body: ChatRequest;
  scenario: Scenario;
  signal: AbortSignal;
  id: string;
  created: number;
  tokens: string[];
  /** The answer was cut at the request's max_tokens, as a real provider does. */
  cutAtMaxTokens: boolean;
  /** Thinking tokens billed: the scenario's, cut at max_tokens unless it lets them run past. */
  thoughts: number;
}

/** The SSE frames of one dialect. */
interface Frames {
  delta(text: string, first: boolean): string;
  /** Everything after the last token of a finished answer: finish reason, usage, end marker. */
  end(reason: FinishReason): string;
  /** A chunk of thinking: never answer text. */
  thinking(): string;
  /** An error after the stream started. */
  error(): string;
}

function openAiFrames(reply: Reply): Frames {
  const { body, scenario, tokens } = reply;
  const chunk = (choices: unknown[], extra: Record<string, unknown> = {}): string =>
    `data: ${JSON.stringify({
      id: reply.id,
      object: "chat.completion.chunk",
      created: reply.created,
      model: body.model,
      choices,
      ...extra,
    })}\n\n`;
  return {
    delta: (text, first) => chunk([{ index: 0, delta: first ? { role: "assistant", content: text } : { content: text }, finish_reason: null }]),
    // OpenRouter's shape: the thought in delta.reasoning, content empty.
    thinking: () => chunk([{ index: 0, delta: { content: "", reasoning: "…" }, finish_reason: null }]),
    end(reason) {
      let frames = chunk([{ index: 0, delta: {}, finish_reason: reason }]);
      if (body.stream_options?.include_usage === true && scenario.omitUsage !== true) {
        frames += chunk([], { usage: openAiUsage(usage(body, tokens.length, reply.thoughts), scenario.badUsage, reply.thoughts) });
      }
      return `${frames}data: [DONE]\n\n`;
    },
    // OpenRouter's documented shape for an error after the stream started.
    error: () =>
      chunk([{ index: 0, delta: { content: "" }, finish_reason: "error" }], {
        error: { code: "server_error", message: "Provider disconnected unexpectedly" },
      }),
  };
}

const GEMINI_FINISH: Record<FinishReason, string> = { stop: "STOP", length: "MAX_TOKENS", content_filter: "SAFETY" };

function geminiFrames(reply: Reply): Frames {
  const { body, scenario, tokens } = reply;
  const event = (fields: Record<string, unknown>): string =>
    `data: ${JSON.stringify({ ...fields, modelVersion: body.model, responseId: reply.id })}\n\n`;
  return {
    delta: (text) => event({ candidates: [{ content: { parts: [{ text }], role: "model" }, index: 0 }] }),
    thinking: () => event({ candidates: [{ content: { parts: [{ text: "…", thought: true }], role: "model" }, index: 0 }] }),
    // No [DONE] in this dialect: the last event carries the finish reason (and usage), then the body ends.
    end(reason) {
      const counted = usage(body, tokens.length, 0);
      const thoughts = reply.thoughts;
      const sent = spoilt(counted.prompt_tokens, counted.completion_tokens, scenario.badUsage);
      return event({
        candidates: [{ content: { parts: [{ text: "" }], role: "model" }, finishReason: GEMINI_FINISH[reason], index: 0 }],
        ...(scenario.omitUsage === true
          ? {}
          : {
              usageMetadata: {
                promptTokenCount: sent.prompt,
                candidatesTokenCount: sent.completion,
                totalTokenCount: counted.prompt_tokens + counted.completion_tokens + thoughts,
                ...(thoughts > 0 ? { thoughtsTokenCount: thoughts } : {}),
              },
            }),
      });
    },
    error: () => event({ error: { code: 500, message: "Provider disconnected unexpectedly", status: "INTERNAL" } }),
  };
}

async function streamAnswer(reply: Reply): Promise<void> {
  const { res, scenario, signal, tokens } = reply;
  const frames = reply.dialect === "gemini" ? geminiFrames(reply) : openAiFrames(reply);
  const write = (text: string): void => {
    if (!res.writableEnded && !res.destroyed) res.write(text);
  };
  const sendHeaders = (): void => {
    if (res.headersSent) return;
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders();
  };

  /** Waits, sending a thinking chunk every thinkingEveryMs if the scenario thinks. */
  const thinkingEvery = scenario.thinkingEveryMs ?? 0;
  const wait = async (ms: number): Promise<void> => {
    if (thinkingEvery === 0) return void (await sleep(ms, undefined, { signal }));
    sendHeaders();
    for (let waited = 0; waited < ms; ) {
      const step = Math.min(thinkingEvery, ms - waited);
      await sleep(step, undefined, { signal });
      waited += step;
      if (waited < ms || step === thinkingEvery) write(frames.thinking());
    }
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
    await wait(firstTokenDelay);
  }
  sendHeaders();

  const failAfter = failurePoint(scenario);
  const sendCount = failAfter === undefined ? tokens.length : Math.min(failAfter, tokens.length);
  for (let i = 0; i < sendCount; i++) {
    if (i > 0) await wait(scenario.tokenDelayMs ?? 0);
    write(frames.delta(tokens[i] ?? "", i === 0));
  }

  if (failAfter !== undefined) {
    // A break part way comes when the next token would have: one token gap after the last.
    if (sendCount > 0) await wait(scenario.tokenDelayMs ?? 0);
    switch (scenario.failMode ?? "error-event") {
      case "error-event":
        write(frames.error());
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

  write(frames.end(reply.cutAtMaxTokens ? "length" : (scenario.finishReason ?? "stop")));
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
      usage: openAiUsage(usage(body, tokens.length, reply.thoughts), scenario.badUsage, reply.thoughts),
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

/**
 * A real provider never sends more than max_tokens: it stops there with finish_reason "length".
 * Thinking comes first and counts inside the limit, so the answer gets what's left; a model that
 * thinks up to the limit answers nothing, cut at "length". Unless the scenario lets thinking run past.
 */
function withinMaxTokens(tokens: string[], maxTokens: unknown, scenario: Scenario): { tokens: string[]; cutAtMaxTokens: boolean; thoughts: number } {
  const wanted = scenario.thoughtTokens ?? 0;
  if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1) return { tokens, cutAtMaxTokens: false, thoughts: wanted };
  const thoughts = scenario.thoughtsBeyondMaxTokens === true ? wanted : Math.min(wanted, maxTokens);
  const room = scenario.thoughtsBeyondMaxTokens === true ? maxTokens : maxTokens - thoughts;
  if (tokens.length <= room && !(room === 0 && wanted > 0)) return { tokens, cutAtMaxTokens: false, thoughts };
  return { tokens: tokens.slice(0, room), cutAtMaxTokens: true, thoughts };
}

function failurePoint(scenario: Scenario): number | undefined {
  if (scenario.failAfterTokens !== undefined) return scenario.failAfterTokens;
  return scenario.failMode === undefined ? undefined : 0;
}

/** Deterministic, roughly 4 characters per prompt token. Reasoning tokens count as completion, as OpenAI reports them. */
function usage(body: ChatRequest, answerTokens: number, thoughts: number) {
  const completionTokens = answerTokens + thoughts;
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

/** The prompt and completion counts as sent: the real ones, or spoilt the way the scenario asks. */
function spoilt(prompt: number, completion: number, bad: BadUsage | undefined): { prompt: unknown; completion: unknown } {
  switch (bad) {
    case undefined:
      return { prompt, completion };
    case "null":
      return { prompt: null, completion: null };
    case "text":
      return { prompt: String(prompt), completion: String(completion) };
    case "negative":
      return { prompt: -prompt, completion };
    case "fraction":
      return { prompt: prompt + 0.5, completion };
    case "missing":
      return { prompt: undefined, completion: undefined }; // left out of the JSON: only the total is sent
    case "huge":
      return { prompt: 2 ** 53, completion };
  }
}

/** OpenAI's usage object, with the counts spoilt if the scenario asks; the total stays a real number. */
function openAiUsage(counted: ReturnType<typeof usage>, bad: BadUsage | undefined, thoughts: number) {
  const sent = spoilt(counted.prompt_tokens, counted.completion_tokens, bad);
  return {
    prompt_tokens: sent.prompt,
    completion_tokens: sent.completion,
    total_tokens: counted.total_tokens,
    ...(thoughts > 0 ? { completion_tokens_details: { reasoning_tokens: thoughts } } : {}),
  };
}

const GEMINI_STREAM_PATH = /^\/v1beta\/models\/([^/:]+):streamGenerateContent$/;

/** A Gemini request in the OpenAI shape the scenarios work on: system text first, "model" turns as assistant. */
function parseGeminiRequest(value: unknown, model: string): ChatRequest | string {
  if (!isRecord(value)) return "body must be a JSON object";
  if (!Array.isArray(value.contents) || value.contents.length === 0) return "contents must be a non-empty array";
  const textOf = (content: unknown): string | undefined => {
    if (!isRecord(content) || !Array.isArray(content.parts) || content.parts.length === 0) return undefined;
    let text = "";
    for (const part of content.parts) {
      if (!isRecord(part) || typeof part.text !== "string") return undefined;
      text += part.text;
    }
    return text;
  };
  const messages: ChatMessage[] = [];
  if (value.systemInstruction !== undefined) {
    const text = textOf(value.systemInstruction);
    if (text === undefined) return "systemInstruction needs parts with text";
    messages.push({ role: "system", content: text });
  }
  for (const content of value.contents) {
    const text = textOf(content);
    if (!isRecord(content) || text === undefined) return "each content needs parts with text";
    if (content.role !== "user" && content.role !== "model") return "role must be either 'user' or 'model'";
    messages.push({ role: content.role === "model" ? "assistant" : "user", content: text });
  }
  const config = isRecord(value.generationConfig) ? value.generationConfig : {};
  return {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(config.maxOutputTokens !== undefined ? { max_tokens: config.maxOutputTokens } : {}),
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

function sendError(res: ServerResponse, status: number, message: string, retryAfterSeconds?: number, dialect: FakeDialect = "openai", reason?: string, retryDelay?: string): void {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (retryAfterSeconds !== undefined) headers["retry-after"] = String(retryAfterSeconds);
  res.writeHead(status, headers);
  // Google's shape: the reason in an ErrorInfo detail (a bad key: 400, INVALID_ARGUMENT, API_KEY_INVALID),
  // and the wait of a 429 in a RetryInfo detail.
  const details = [
    ...(reason === undefined ? [] : [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com" }]),
    ...(retryDelay === undefined ? [] : [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }]),
  ];
  const error =
    dialect === "gemini"
      ? { code: status, message, status: googleStatus(status), ...(details.length > 0 ? { details } : {}) }
      : { message, type: errorType(status), code: status };
  res.end(JSON.stringify({ error }));
}

/** A 429 as OpenRouter sends it: its own limit on the key, or one model's provider refusing. */
function sendOpenRouterLimit(res: ServerResponse, model: string, source: RateLimitSource, retryAfterSeconds?: number): void {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (retryAfterSeconds !== undefined) headers["retry-after"] = String(retryAfterSeconds);
  if (source === "account") {
    headers["x-ratelimit-limit"] = "20";
    headers["x-ratelimit-remaining"] = "0";
    headers["x-ratelimit-reset"] = String(Date.now() + 60_000);
    res.writeHead(429, headers);
    res.end(JSON.stringify({ error: { message: "Rate limit exceeded", code: 429, metadata: { error_type: "rate_limit_exceeded" } } }));
    return;
  }
  res.writeHead(429, headers);
  const metadata = {
    raw: `${model} is temporarily rate-limited upstream. Please retry shortly.`,
    provider_name: "Fake AI Studio",
    is_byok: false,
    provider_error_code: "429",
    limit_source: "upstream_provider_shared_pool",
  };
  res.end(JSON.stringify({ error: { message: "Provider returned error", code: 429, metadata } }));
}

/** Google's status names for the codes the fake sends. */
function googleStatus(status: number): string {
  const names: Record<number, string> = {
    400: "INVALID_ARGUMENT",
    401: "UNAUTHENTICATED",
    403: "PERMISSION_DENIED",
    404: "NOT_FOUND",
    429: "RESOURCE_EXHAUSTED",
    500: "INTERNAL",
    503: "UNAVAILABLE",
    504: "DEADLINE_EXCEEDED",
  };
  return names[status] ?? "UNKNOWN";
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
