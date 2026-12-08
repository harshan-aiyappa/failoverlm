/**
 * Writes the answer back to the client as an OpenAI-compatible stream, so any
 * OpenAI client works against FailoverLM by changing only its base URL.
 */
import type { Usage } from "../usage.ts";

export interface EncoderMeta {
  id: string;
  /** The model that actually answered (the route's target), not the route name. */
  model: string;
  created: number;
}

export interface SseEncoder {
  delta(text: string): string;
  finish(reason: string): string;
  usage(usage: Usage): string;
  /** An error after the stream started, in the shape OpenRouter uses. */
  error(message: string): string;
  done(): string;
}

export function createSseEncoder(meta: EncoderMeta): SseEncoder {
  let roleSent = false;
  const chunk = (choices: unknown[], extra: Record<string, unknown> = {}): string =>
    `data: ${JSON.stringify({
      id: meta.id,
      object: "chat.completion.chunk",
      created: meta.created,
      model: meta.model,
      choices,
      ...extra,
    })}\n\n`;

  return {
    delta(text) {
      const delta = roleSent ? { content: text } : { role: "assistant", content: text };
      roleSent = true;
      return chunk([{ index: 0, delta, finish_reason: null }]);
    },
    finish(reason) {
      return chunk([{ index: 0, delta: {}, finish_reason: reason }]);
    },
    usage(usage) {
      return chunk([], {
        usage: {
          prompt_tokens: usage.inputTokens,
          completion_tokens: usage.outputTokens,
          total_tokens: usage.inputTokens + usage.outputTokens,
          ...(usage.estimated ? { estimated: true } : {}),
        },
      });
    },
    error(message) {
      return chunk([{ index: 0, delta: { content: "" }, finish_reason: "error" }], {
        error: { code: "upstream_error", message },
      });
    },
    done() {
      return "data: [DONE]\n\n";
    },
  };
}
