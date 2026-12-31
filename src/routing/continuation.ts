/**
 * Mid-stream failover: who continues a broken answer, and what they're sent.
 *
 * The chain that continues an answer isn't the chain that starts it. Targets
 * that already failed in this request are left out, targets marked "none" never
 * continue, and prefill targets go first because their joins were clean in
 * testing (design note 4: 6 of 6, against 0 of 6 by instruction before cleaning).
 * Otherwise the route's order holds.
 *
 * What the caller has seen is part of the continuing target's input, so it is
 * treated like any other untrusted input: it goes in as the assistant's own
 * words, never as a system message.
 */
import type { ChatMessage, ChatRequest } from "../api/chat-request.ts";
import type { ResolvedTarget } from "../config.ts";
import { estimateTokens } from "../usage.ts";

/** The user message sent to an "instruction" target after the partial answer. */
export const CONTINUE_INSTRUCTION =
  "Continue your previous answer from exactly where it stopped, even if it stopped mid-sentence. " +
  "Do not repeat any of it, do not add a preface, and keep its formatting: an open list or code block carries on.";

export const targetKey = (target: Pick<ResolvedTarget, "providerName" | "model">): string => `${target.providerName}/${target.model}`;

/** Targets that may continue an answer, best first. `exclude` holds targetKey()s of targets that failed in this request. */
export function continuationCandidates(targets: readonly ResolvedTarget[], exclude: ReadonlySet<string>): ResolvedTarget[] {
  const usable = targets.filter((target) => target.continuation !== "none" && !exclude.has(targetKey(target)));
  return [...usable.filter((target) => target.continuation === "prefill"), ...usable.filter((target) => target.continuation === "instruction")];
}

/**
 * The request a continuing target gets, or undefined when the answer has
 * already used the caller's max_tokens.
 *
 * - Nothing seen yet: the original request, unchanged (a restart nobody saw).
 * - prefill: the partial answer is the start of the target's own reply.
 * - instruction: the partial answer, then a user message asking to continue it.
 * max_tokens shrinks by the tokens already in the answer (estimated).
 */
export function continuationRequest(request: ChatRequest, seen: string, target: ResolvedTarget): ChatRequest | undefined {
  if (seen === "") return request;
  if (target.continuation === "none") throw new Error(`${targetKey(target)} does not continue answers`);

  let maxTokens: number | undefined;
  if (request.max_tokens !== undefined) {
    maxTokens = request.max_tokens - estimateTokens(seen);
    if (maxTokens < 1) return undefined;
  }

  // A caller that sent its own prefill: the partial answer extends it.
  const last = request.messages.at(-1);
  const messages: ChatMessage[] =
    last?.role === "assistant"
      ? [...request.messages.slice(0, -1), { role: "assistant", content: last.content + seen }]
      : [...request.messages, { role: "assistant", content: seen }];
  if (target.continuation === "instruction") messages.push({ role: "user", content: CONTINUE_INSTRUCTION });

  return { ...request, messages, ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}) };
}
