/**
 * The Gemini dialect: Google's generateContent API, as AI Studio serves it.
 *
 * Built from Google's API reference (checked 9 Dec 2026) and tested against the
 * fake provider's Gemini mode. Checked against Google on 14 Dec 2026: a real
 * stream is recorded (test/fixtures/gemini-flash-stream.sse) and this parser
 * reads it unchanged; usageMetadata came on every event, maxOutputTokens bounded
 * the thinking, and the temperature range is 0 to 2 (ADR 0008). Where the
 * reference is silent, the choice is written down here and in ADR 0008 instead
 * of guessed at quietly.
 *
 * How it differs from the OpenAI dialect, and what this file does about it:
 * - Roles are "user" and "model", and system text is a separate
 *   `systemInstruction`. Every system message goes there, in order.
 * - The key goes in an `x-goog-api-key` header, the model in the URL path.
 * - Parameters live in `generationConfig` under other names
 *   (max_tokens → maxOutputTokens, top_p → topP, stop → stopSequences).
 * - The stream (`?alt=sse`) has no [DONE]: it ends when the body ends, so a
 *   clean end is a mapped finish reason and no error on the way.
 * - Finish reasons are an enum of 20-odd values. They map onto the three a
 *   caller knows (stop, length, content_filter); the rest, OTHER and the
 *   malformed ones among them, are errors, so an answer cut off that way after
 *   some text fails over like any other broken stream.
 * - Usage counts thinking separately (`thoughtsTokenCount`). Thinking is billed
 *   as output, so output is candidates + thoughts, and the thoughts are also
 *   reported as reasoning tokens. The count is taken from the finished stream
 *   only: a stream that breaks gets the gateway's labelled estimate, the same
 *   as the OpenAI dialect.
 * - Thought parts (`thought: true`) are never passed to the caller. Each chunk
 *   with one is a `thinking` event: a sign of life for the timers.
 * - A 400 is usually a request every target of this dialect would refuse, but
 *   Google also sends 400 for a bad API key (checked 11 Dec 2026: reason
 *   API_KEY_INVALID). readGeminiError reads that case from the body, so the
 *   chain treats it like a 401: our config, try the next target.
 */
import type { ChatMessage, ChatRequest } from "../api/chat-request.ts";
import type { Env, ResolvedTarget } from "../config.ts";
import type { StreamEvent, StreamParser } from "../stream/sse-parser.ts";
import { isTokenCount } from "../usage.ts";
import type { KnownError, RateLimit } from "./dialect.ts";
import type { UpstreamCall } from "./openai-compatible.ts";

interface Content {
  role: "user" | "model";
  parts: { text: string }[];
}

export function buildGeminiCall(target: ResolvedTarget, request: ChatRequest, env: Env): UpstreamCall {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  const keyEnv = target.provider.apiKeyEnv;
  if (keyEnv !== undefined) {
    const key = env[keyEnv];
    if (!key) throw new Error(`provider "${target.providerName}" needs ${keyEnv}, which is not set`);
    headers["x-goog-api-key"] = key;
  }

  const system = request.messages.filter((message) => message.role === "system").map((message) => message.content);
  let contents = toContents(request.messages);
  const body: Record<string, unknown> = {};
  if (contents.length === 0) {
    // System messages only: OpenAI-style APIs accept that, Gemini needs a turn. The text becomes the turn.
    contents = [{ role: "user", parts: [{ text: system.join("\n\n") }] }];
  } else if (system.length > 0) {
    body.systemInstruction = { parts: [{ text: system.join("\n\n") }] };
  }
  body.contents = contents;

  const generationConfig: Record<string, unknown> = {};
  if (request.max_tokens !== undefined) generationConfig.maxOutputTokens = request.max_tokens;
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.top_p !== undefined) generationConfig.topP = request.top_p;
  if (request.stop !== undefined) generationConfig.stopSequences = typeof request.stop === "string" ? [request.stop] : request.stop;
  if (request.seed !== undefined) generationConfig.seed = request.seed;
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

  const model = encodeURIComponent(target.model.replace(/^models\//, ""));
  return {
    url: `${target.provider.baseUrl.replace(/\/+$/, "")}/models/${model}:streamGenerateContent?alt=sse`,
    headers,
    body: JSON.stringify(body),
  };
}

/** User and assistant messages as Gemini turns; turns in a row from the same side are merged into one. */
function toContents(messages: readonly ChatMessage[]): Content[] {
  const contents: Content[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const role = message.role === "assistant" ? "model" : "user";
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push({ text: message.content });
    else contents.push({ role, parts: [{ text: message.content }] });
  }
  return contents;
}

/** Finish reasons a caller already knows. Anything else, apart from "not finished", is an error. */
const FINISH_REASONS: Readonly<Record<string, string>> = {
  STOP: "stop",
  MAX_TOKENS: "length",
  // The answer stopped and could be resumed with Google's own token: to the caller, it was cut short.
  CONTINUATION: "length",
  SAFETY: "content_filter",
  RECITATION: "content_filter",
  LANGUAGE: "content_filter",
  BLOCKLIST: "content_filter",
  PROHIBITED_CONTENT: "content_filter",
  SPII: "content_filter",
  IMAGE_SAFETY: "content_filter",
  IMAGE_PROHIBITED_CONTENT: "content_filter",
  IMAGE_RECITATION: "content_filter",
};
const NOT_FINISHED = new Set(["", "FINISH_REASON_UNSPECIFIED"]);

/** The parts of a GenerateContentResponse the parser reads. All optional: never trust a provider's shape. */
interface Chunk {
  candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] }; finishReason?: unknown }[];
  promptFeedback?: { blockReason?: unknown };
  usageMetadata?: {
    promptTokenCount?: unknown;
    toolUsePromptTokenCount?: unknown;
    candidatesTokenCount?: unknown;
    thoughtsTokenCount?: unknown;
  } | null;
  error?: { message?: unknown; status?: unknown };
}

export function createGeminiParser(): StreamParser {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let sawFinish = false;
  let sawError = false;
  let usage: { inputTokens: number; outputTokens: number; reasoningTokens?: number } | undefined;

  function readLine(line: string, events: StreamEvent[]): void {
    if (line === "") {
      if (data.length > 0) handleEvent(data.join("\n"), events);
      data = [];
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("data:")) {
      const value = line.slice("data:".length);
      data.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }

  function handleEvent(payload: string, events: StreamEvent[]): void {
    if (sawError) return; // nothing after an error counts
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      fail(events, "event data is not JSON");
      return;
    }
    // `data: null` or `data: 5` is valid JSON but not a response; reading fields off null would throw.
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      fail(events, "event data is not a JSON object");
      return;
    }
    const chunk = parsed as Chunk;
    if (chunk.error !== undefined) {
      const { message, status } = chunk.error;
      fail(events, typeof message === "string" ? message : typeof status === "string" ? status : "provider error");
      return;
    }

    const reported = usageOf(chunk.usageMetadata);
    if (reported !== undefined) usage = reported;

    const candidate = chunk.candidates?.[0];
    const blocked = chunk.promptFeedback?.blockReason;
    if (candidate === undefined && typeof blocked === "string" && blocked !== "") {
      // The prompt itself was refused: no candidates, no text. The chain treats it as an empty answer.
      finish(events, "content_filter");
      return;
    }

    let text = "";
    let thinking = false;
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought === true) {
        thinking = true; // the model's thinking is never the caller's answer, only a sign of life
        continue;
      }
      if (typeof part.text === "string") text += part.text;
    }
    if (thinking) events.push({ type: "thinking" });
    if (text !== "") events.push({ type: "delta", text });

    const reason = candidate?.finishReason;
    if (typeof reason === "string" && !NOT_FINISHED.has(reason)) {
      const mapped = FINISH_REASONS[reason];
      if (mapped === undefined) fail(events, `the answer ended with ${reason}`);
      else finish(events, mapped);
    } else if (sawFinish && reported !== undefined) {
      // A count that comes after the finish replaces the one sent with it.
      events.push({ type: "usage", ...reported });
    }
  }

  function finish(events: StreamEvent[], reason: string): void {
    sawFinish = true;
    events.push({ type: "finish", reason });
    if (usage !== undefined) events.push({ type: "usage", ...usage });
  }

  function fail(events: StreamEvent[], message: string): void {
    sawError = true;
    events.push({ type: "error", message });
  }

  return {
    push(chunk) {
      const events: StreamEvent[] = [];
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        readLine(raw.endsWith("\r") ? raw.slice(0, -1) : raw, events);
      }
      return events;
    },
    end() {
      // No [DONE] in this dialect: a finish reason and no error is a clean end. A cut-off event is dropped.
      return { endedCleanly: sawFinish && !sawError };
    },
  };
}

/**
 * Input and billed output from usageMetadata, or undefined when it can't be trusted, so the gateway
 * estimates instead and says so. The prompt count must be there: every request has a prompt, and
 * reading a missing one as 0 would under-bill. The other counts may be left out (Gemini omits
 * candidatesTokenCount for an empty answer, and the rest when unused), but one that is sent and isn't a
 * whole number, 0 or more, makes the whole report untrusted, as in the OpenAI dialect.
 */
function usageOf(metadata: Chunk["usageMetadata"]): { inputTokens: number; outputTokens: number; reasoningTokens?: number } | undefined {
  if (metadata === undefined || metadata === null || typeof metadata !== "object") return undefined;
  const prompt = metadata.promptTokenCount;
  if (!isTokenCount(prompt)) return undefined;
  const optional = [metadata.candidatesTokenCount, metadata.toolUsePromptTokenCount, metadata.thoughtsTokenCount];
  if (optional.some((value) => value !== undefined && !isTokenCount(value))) return undefined;
  const [candidates = 0, toolUse = 0, thoughts] = optional as (number | undefined)[];
  return { inputTokens: prompt + toolUse, outputTokens: candidates + (thoughts ?? 0), ...(thoughts !== undefined ? { reasoningTokens: thoughts } : {}) };
}

/**
 * Error bodies this dialect knows how to read. Only cases seen from the real API are listed: a
 * bad key is HTTP 400 INVALID_ARGUMENT with an ErrorInfo whose reason is API_KEY_INVALID
 * (11 Dec 2026, a made-up key and a synthetic prompt). Anything else is read by its status alone.
 */
const KEY_ERROR_REASONS = new Set(["API_KEY_INVALID"]);

export function readGeminiError(status: number, body: string): KnownError | undefined {
  if (status !== 400) return undefined;
  for (const detail of detailsOf(body)) {
    const reason = (detail as { reason?: unknown } | null)?.reason;
    if (typeof reason === "string" && KEY_ERROR_REASONS.has(reason)) return { actsAs: 401, reason };
  }
  return undefined;
}

const RETRY_INFO = "type.googleapis.com/google.rpc.RetryInfo";
/** A protobuf Duration in JSON: whole seconds, up to 9 decimals, then "s" ("77186s", "1.5s"). Never negative here. */
const DURATION = /^(\d{1,12})(?:\.(\d{1,9}))?s$/;
/** The longest a Duration can be (about 10,000 years); more isn't one. */
const MAX_DURATION_SECONDS = 315_576_000_000;

/**
 * A 429 from Google. It sends no Retry-After (14 Dec 2026, the free tier's daily quota); the wait is a
 * google.rpc.RetryInfo in the body's details: "clients should wait at least this long". If there are
 * several, the longest covers them all. One that isn't a Duration is ignored.
 */
export function readGeminiRateLimit(_headers: Headers, body: string): RateLimit {
  const waits = detailsOf(body).flatMap((detail) => {
    const { "@type": type, retryDelay } = (detail ?? {}) as { "@type"?: unknown; retryDelay?: unknown };
    const ms = type === RETRY_INFO ? durationMs(retryDelay) : undefined;
    return ms === undefined ? [] : [ms];
  });
  return { scope: "account", ...(waits.length > 0 ? { retryAfterMs: Math.max(...waits) } : {}) };
}

/** A Duration in milliseconds, rounded up: waiting a little longer is always safe. */
function durationMs(value: unknown): number | undefined {
  const match = typeof value === "string" ? DURATION.exec(value) : null;
  if (match === null) return undefined;
  const seconds = Number(match[1]);
  if (seconds > MAX_DURATION_SECONDS) return undefined;
  return seconds * 1000 + Math.ceil(Number((match[2] ?? "0").padEnd(9, "0")) / 1_000_000);
}

/** The `details` list of a Google error body, or nothing if the body isn't one. */
function detailsOf(body: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const details = (parsed as { error?: { details?: unknown } | null } | null)?.error?.details;
  return Array.isArray(details) ? details : [];
}
