/**
 * Turns the bytes of an OpenAI-compatible SSE stream into normalised events,
 * and says at the end whether the stream finished properly.
 *
 * Exercise 1 (S1): implement createStreamParser so `npm test` passes
 * test/sse-parser.test.ts. That file is the spec.
 */

export type StreamEvent =
  /** Answer text: choices[0].delta.content, when it's a non-empty string. */
  | { type: "delta"; text: string }
  /** choices[0].finish_reason, when it's a string other than "error". */
  | { type: "finish"; reason: string }
  /** usage.prompt_tokens and usage.completion_tokens, from whichever chunk carries them. */
  | { type: "usage"; inputTokens: number; outputTokens: number }
  /** An error object inside the stream, or data that isn't JSON. */
  | { type: "error"; message: string };

export interface StreamParser {
  /** Feed bytes as they arrive, cut anywhere. Returns the events those bytes completed, in order. */
  push(chunk: Uint8Array): StreamEvent[];
  /**
   * Call once, when the body ends. endedCleanly is true only if the stream had a
   * finish_reason, then [DONE], and no error on the way (the terminal-event rule).
   */
  end(): { endedCleanly: boolean };
}

export function createStreamParser(): StreamParser {
  return {
    push() {
      throw new Error("not implemented yet (exercise 1)");
    },
    end() {
      throw new Error("not implemented yet (exercise 1)");
    },
  };
}
