/**
 * Token usage: the provider's numbers when it sends them, otherwise an estimate
 * that is labelled as one. The two are never mixed silently.
 *
 * The estimate counts ASCII characters at 4 per token and every other character
 * at 1.5 tokens. Plain "characters / 4" is badly wrong for Indian languages.
 * Measured against mistral 7B's real prompt counts (Ollama, 8 Dec 2026):
 *
 *   text      real   chars/4        bytes/4        this estimate
 *   English     18   21 (+17%)      21 (+17%)      21 (+17%)
 *   Hindi       87   20 (-77%)      51 (-41%)      98 (+13%)
 *   Kannada     99   18 (-82%)      46 (-54%)      88 (-11%)
 *   Code        35   29 (-17%)      29 (-17%)      29 (-17%)
 *
 * It follows one model's tokenizer; others differ (models with large
 * vocabularies split Indian scripts far less). It is a fallback, used only when
 * a provider reports no usage.
 */

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** How many of the output tokens were the model's thinking, when the provider says (never estimated). */
  reasoningTokens?: number;
  /** True when the numbers are the gateway's estimate, not the provider's count. */
  estimated: boolean;
}

/**
 * A token count a bill can be built on: a whole number, 0 or more, small enough
 * to add exactly. Every count a provider sends is checked with this before it's
 * believed; a count that fails is treated as missing, so the estimate is used.
 */
export function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Chat-template tokens around each message (measured: 4 for mistral). */
const PER_MESSAGE_TOKENS = 4;

export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const character of text) {
    if ((character.codePointAt(0) ?? 0) <= 0x7f) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other * 1.5);
}

export function estimateInputTokens(messages: readonly { content: string }[]): number {
  let total = 0;
  for (const message of messages) total += estimateTokens(message.content) + PER_MESSAGE_TOKENS;
  return total;
}

/** The usage to record for a finished request. */
export function settleUsage(
  reported: { inputTokens: number; outputTokens: number; reasoningTokens?: number } | undefined,
  messages: readonly { content: string }[],
  outputText: string,
): Usage {
  if (reported !== undefined) return { ...reported, estimated: false };
  return {
    inputTokens: estimateInputTokens(messages),
    outputTokens: estimateTokens(outputText),
    estimated: true,
  };
}
