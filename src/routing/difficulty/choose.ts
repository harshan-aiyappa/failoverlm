/**
 * Picks the tier for one request on a route that routes by difficulty
 * (ADR 0010). The scorer returns a number; the config's threshold turns it
 * into a tier; the tier names a route the caller's key already reached
 * through the tiered name. Nothing here can widen what a caller may use.
 *
 * A tier can also come from outside the scorer:
 * - override: the caller's x-failoverlm-tier header, which the server has
 *   already checked against the route and the key (decision 6);
 * - repair: a prompt run's repair keeps the tier its first answer used
 *   (D3 sends repairs to the strong tier instead, decision 8).
 */
import type { ResolvedDifficulty, ResolvedRoute, Tier } from "../../config.ts";
import { heuristicScore } from "./heuristic.ts";

/** How the tier was chosen, as recorded on the span, the counter and every ledger row. */
export type TierChosenBy = "heuristic" | "override" | "repair";

export interface TierDecision {
  tier: Tier;
  /** The tier's own route: its chain is the one walked. */
  route: ResolvedRoute;
  scorer: TierChosenBy;
  /** The score, when a scorer ran (0 easy … 1 hard). */
  difficulty?: number;
  /** How long scoring took, in milliseconds. */
  scorerMs: number;
}

/** A tier chosen before the handler runs: the caller's override, or a repair keeping its first tier. */
export interface PresetTier {
  tier: Tier;
  by: "override" | "repair";
}

export function chooseTier(difficulty: ResolvedDifficulty, text: string, preset?: PresetTier): TierDecision {
  if (preset !== undefined) return { tier: preset.tier, route: difficulty[preset.tier], scorer: preset.by, scorerMs: 0 };
  const started = performance.now();
  const { score } = heuristicScore(text);
  const scorerMs = Math.round((performance.now() - started) * 1000) / 1000;
  // Strong at or above the threshold. In D2 the exercise's decideTier makes this call.
  const tier: Tier = score >= difficulty.threshold ? "strong" : "fast";
  return { tier, route: difficulty[tier], scorer: "heuristic", difficulty: score, scorerMs };
}
