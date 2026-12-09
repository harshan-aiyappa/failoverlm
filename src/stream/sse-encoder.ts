/**
 * Writes the answer back to the client as an OpenAI-compatible stream, so any
 * OpenAI client works against FailoverLM by changing only its base URL.
 *
 * One extension: when another model takes over an answer part way through, a
 * chunk with an empty delta carries a `failover` field saying who took over,
 * from whom, how, and after how much text. OpenAI clients skip the unknown field;
 * the text stays seamless, the metadata stays honest. Chunks after it name the
 * new model.
 */
import type { Usage } from "../usage.ts";

export interface FailoverInfo {
  /** provider/model that broke. */
  from: string;
  /** provider/model that carries on. */
  to: string;
  /** How it carries on. restart: nothing had reached the caller yet, so it starts over. */
  method: "prefill" | "instruction" | "restart";
  /** Why the first one broke, as logged (e.g. upstream_stalled). */
  reason: string;
  /** Characters of answer the caller had when it broke. */
  seenChars: number;
}

export interface EncoderMeta {
  id: string;
  /** The model that actually answered (the route's target), not the route name. */
  model: string;
  created: number;
}

export interface SseEncoder {
  delta(text: string): string;
  /** Announces a failover; later chunks name `to`'s model. */
  failover(info: FailoverInfo, model: string): string;
  /** An SSE comment: keeps the caller's connection and timers alive while the next model starts. */
  keepAlive(): string;
  finish(reason: string): string;
  usage(usage: Usage): string;
  /** An error after the stream started, in the shape OpenRouter uses. */
  /** The last chunk of a stream that can't finish: `code` says why (default upstream_error). */
  error(message: string, code?: string): string;
  done(): string;
}

export function createSseEncoder(meta: EncoderMeta): SseEncoder {
  let roleSent = false;
  let model = meta.model;
  const chunk = (choices: unknown[], extra: Record<string, unknown> = {}): string =>
    `data: ${JSON.stringify({
      id: meta.id,
      object: "chat.completion.chunk",
      created: meta.created,
      model,
      choices,
      ...extra,
    })}\n\n`;

  return {
    delta(text) {
      const delta = roleSent ? { content: text } : { role: "assistant", content: text };
      roleSent = true;
      return chunk([{ index: 0, delta, finish_reason: null }]);
    },
    failover(info, nextModel) {
      model = nextModel;
      return chunk([{ index: 0, delta: {}, finish_reason: null }], { failover: info });
    },
    keepAlive() {
      return ": keep-alive\n\n";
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
    error(message, code = "upstream_error") {
      return chunk([{ index: 0, delta: { content: "" }, finish_reason: "error" }], {
        error: { code, message },
      });
    },
    done() {
      return "data: [DONE]\n\n";
    },
  };
}
