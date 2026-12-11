/**
 * Turns the bytes of an OpenAI-compatible SSE stream into normalised events,
 * and says at the end whether the stream finished properly.
 *
 * Exercise 1 (S1): implement createStreamParser so `npm test` passes
 * test/sse-parser.test.ts. That file is the spec.
 */
import { isTokenCount } from "../usage.ts";

export type StreamEvent =
  /** Answer text: choices[0].delta.content, when it's a non-empty string. */
  | { type: "delta"; text: string }
  /**
   * The model is thinking: a chunk of reasoning (delta.reasoning, delta.reasoning_content or
   * delta.reasoning_details) arrived. A sign of life for the gateway's timers (checkpoint 2); the
   * thought itself is never passed on, so the event carries no text.
   */
  | { type: "thinking" }
  /** choices[0].finish_reason, when it's stop, length or content_filter. Any other reason is an error. */
  | { type: "finish"; reason: string }
  /**
   * usage.prompt_tokens and usage.completion_tokens, from whichever chunk carries them, and only
   * when both are whole numbers, 0 or more. Otherwise there's no usage event and the gateway estimates.
   * reasoningTokens: how many of the output tokens were thinking, when the provider says.
   */
  | { type: "usage"; inputTokens: number; outputTokens: number; reasoningTokens?: number }
  /** An error object inside the stream, a finish reason the gateway doesn't know, or data that isn't a JSON object. */
  | { type: "error"; message: string };

/**
 * The finish reasons a caller knows. Anything else (tool_calls, function_call, a provider's own
 * reason passed through) is an error, so an answer that ended some other way fails over instead of
 * passing as complete (checkpoint 2, as in the Gemini dialect). The gateway forwards no tools, so a
 * tool call is never an answer it can return.
 */
export const KNOWN_FINISH_REASONS: ReadonlySet<string> = new Set(["stop", "length", "content_filter"]);

export interface StreamParser {
  /** Feed bytes as they arrive, cut anywhere. Returns the events those bytes completed, in order. */
  push(chunk: Uint8Array): StreamEvent[];
  /**
   * Call once, when the body ends. endedCleanly is true only if the stream had a
   * finish_reason, then [DONE], and no error on the way (the terminal-event rule).
   */
  end(): { endedCleanly: boolean };
}

/**
 * The parts of an OpenAI-style chunk the parser reads. All optional and all unknown: never trust a
 * provider's shape. (Typing usage as numbers once let null, "2" and -5 through as exact counts.)
 */
interface Chunk {
  choices?: { delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown; reasoning_details?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } | null } | null;
  error?: { message?: unknown };
}

/** Reasoning in a delta, under any of the names providers use (OpenRouter, DeepSeek, Ollama). */
function isThinking(delta: NonNullable<NonNullable<Chunk["choices"]>[number]["delta"]> | undefined): boolean {
  if (delta === undefined || delta === null || typeof delta !== "object") return false;
  const { reasoning, reasoning_content: content, reasoning_details: details } = delta;
  return (typeof reasoning === "string" && reasoning !== "") || (typeof content === "string" && content !== "") || (Array.isArray(details) && details.length > 0);
}

export function createStreamParser(): StreamParser {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let sawFinish = false;
  let sawDone = false;
  let sawError = false;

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
    if (sawDone) {
      sawError = true;
      events.push({ type: "error", message: "data after [DONE]" });
      return;
    }
    if (payload === "[DONE]") {
      sawDone = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      sawError = true;
      events.push({ type: "error", message: "event data is not JSON" });
      return;
    }
    // `data: null` or `data: 5` is valid JSON but not a chunk; reading fields off null would throw.
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      sawError = true;
      events.push({ type: "error", message: "event data is not a JSON object" });
      return;
    }
    const chunk = parsed as Chunk;
    const choice = chunk.choices?.[0];
    // An error object, or finish_reason "error" without one, is an error event, never a finish.
    if (chunk.error !== undefined || choice?.finish_reason === "error") {
      sawError = true;
      const message = chunk.error?.message;
      events.push({ type: "error", message: typeof message === "string" ? message : "provider error" });
      return;
    }
    if (isThinking(choice?.delta)) events.push({ type: "thinking" });
    const text = choice?.delta?.content;
    if (typeof text === "string" && text !== "") events.push({ type: "delta", text });
    if (typeof choice?.finish_reason === "string") {
      if (!KNOWN_FINISH_REASONS.has(choice.finish_reason)) {
        sawError = true;
        events.push({ type: "error", message: `the answer ended with ${choice.finish_reason}` });
        return;
      }
      sawFinish = true;
      events.push({ type: "finish", reason: choice.finish_reason });
    }
    // Usage is believed only when both counts are whole and not negative. A count that's null, text,
    // negative or fractional is dropped whole, so the gateway estimates and says so; it never reaches a bill.
    const inputTokens = chunk.usage?.prompt_tokens;
    const outputTokens = chunk.usage?.completion_tokens;
    if (isTokenCount(inputTokens) && isTokenCount(outputTokens)) {
      // Reasoning is part of the output count; a reasoning count that can't be trusted is left out, not the usage.
      const reasoningTokens = chunk.usage?.completion_tokens_details?.reasoning_tokens;
      const reasoning = isTokenCount(reasoningTokens) && reasoningTokens <= outputTokens ? { reasoningTokens } : {};
      events.push({ type: "usage", inputTokens, outputTokens, ...reasoning });
    }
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
      // Anything still in `buffer` or `data` is an event cut off part way: dropped, never guessed at.
      return { endedCleanly: sawFinish && sawDone && !sawError };
    },
  };
}
