/**
 * Prices in integer micro-dollars ($1 = 1,000,000). Never floats: a float sum
 * drifts after millions of additions, and a budget compared against a drifted
 * sum is wrong in the worst place.
 *
 * Every cost is rounded up to the next whole micro-dollar, so the gateway never
 * counts less than was spent.
 */
import type { Price } from "../config.ts";

const PER_MTOK = 1_000_000n;

/** What `inputTokens` in and `outputTokens` out cost at `price`, rounded up. */
export function costMicros(price: Price, inputTokens: number, outputTokens: number): number {
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens) || inputTokens < 0 || outputTokens < 0) {
    throw new RangeError(`token counts must be whole and not negative (got ${inputTokens}, ${outputTokens})`);
  }
  // BigInt: 1e9 micro-dollars per million tokens × 1e7 tokens is past 2^53.
  const scaled = BigInt(inputTokens) * BigInt(price.inputMicrosPerMTok) + BigInt(outputTokens) * BigInt(price.outputMicrosPerMTok);
  return Number((scaled + PER_MTOK - 1n) / PER_MTOK);
}
