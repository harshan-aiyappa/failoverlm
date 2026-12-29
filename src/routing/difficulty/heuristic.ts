/**
 * The heuristic difficulty scorer (ADR 0010): reads the request's text and
 * returns a score from 0 (easy) to 1 (hard), with no model call. It is the
 * scorer until kNN lands (D2), and kNN's fallback after that.
 *
 * Four signals, each squashed to 0..1, then weighted:
 * - length: long requests carry more to get right;
 * - numbers: several quantities usually mean arithmetic in several steps,
 *   which is where a small model slips (D0: Mistral 7B got 45 of 100 GSM8K
 *   problems right);
 * - step words: "each", "remaining", "per", "if", "otherwise", "%"… mark a
 *   chain of conditions or operations;
 * - asks for reasoning or code: "step by step", "explain why", a code fence.
 *
 * Weights are set by reasoning, not fitted to the eval set, so the measured
 * curve is an honest baseline (scripts/routing-curve.ts). Known limits: the
 * words are English, so Hindi or Kannada text is scored on length and numbers
 * only; and text written to look hard gets the strong tier, on the caller's
 * own budget (design doc §5).
 */

export interface HeuristicSignals {
  words: number;
  numbers: number;
  stepWords: number;
  asksForReasoning: boolean;
  hasCode: boolean;
}

export interface HeuristicScore {
  /** 0 (easy) to 1 (hard). */
  score: number;
  signals: HeuristicSignals;
}

/** Words that mark a step in a calculation or a condition. Matched as whole words, case ignored. */
const STEP_WORDS = [
  "each",
  "per",
  "every",
  "total",
  "remaining",
  "remainder",
  "left",
  "rest",
  "after",
  "then",
  "if",
  "unless",
  "otherwise",
  "minus",
  "except",
  "difference",
  "average",
  "ratio",
  "twice",
  "half",
  "third",
  "quarter",
  "percent",
  "discount",
  "fee",
  "refund",
  "refunded",
];
const STEP_PATTERN = new RegExp(`\\b(?:${STEP_WORDS.join("|")})\\b|%`, "gi");
const REASONING_PATTERN = /\b(?:step by step|explain why|show your work|prove|derive|compare|trade-?offs?|analy[sz]e|why does|why is)\b/i;
const CODE_PATTERN = /```|\b(?:function|def|class|return|select \* from|import)\b[^\n]*[({:;=]/i;
/** A number as written: 16, 1,330, 12.5, ₹999 (the currency sign isn't part of it). */
const NUMBER_PATTERN = /\d[\d,]*(?:\.\d+)?/g;

/** Where each signal reaches its full weight. */
const FULL_LENGTH_WORDS = 100;
const SHORT_WORDS = 15;
const FULL_NUMBERS = 5;
const FULL_STEP_WORDS = 4;
const WEIGHTS = { length: 0.3, numbers: 0.35, stepWords: 0.25, reasoningOrCode: 0.1 } as const;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function heuristicSignals(text: string): HeuristicSignals {
  return {
    words: text.split(/\s+/).filter(Boolean).length,
    numbers: text.match(NUMBER_PATTERN)?.length ?? 0,
    stepWords: text.match(STEP_PATTERN)?.length ?? 0,
    asksForReasoning: REASONING_PATTERN.test(text),
    hasCode: CODE_PATTERN.test(text),
  };
}

/** Scores a request's text. Pure and fast (well under a millisecond for a few thousand characters). */
export function heuristicScore(text: string): HeuristicScore {
  const signals = heuristicSignals(text);
  const length = clamp01((signals.words - SHORT_WORDS) / (FULL_LENGTH_WORDS - SHORT_WORDS));
  const numbers = clamp01(signals.numbers / FULL_NUMBERS);
  const steps = clamp01(signals.stepWords / FULL_STEP_WORDS);
  const extra = signals.asksForReasoning || signals.hasCode ? 1 : 0;
  const score = WEIGHTS.length * length + WEIGHTS.numbers * numbers + WEIGHTS.stepWords * steps + WEIGHTS.reasoningOrCode * extra;
  // Rounded so the same text logs the same score everywhere, and a threshold comparison is exact.
  return { score: Math.round(clamp01(score) * 1000) / 1000, signals };
}
