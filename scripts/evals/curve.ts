/**
 * The routing curve of a difficulty scorer, from a per-tier table (each item
 * answered by both tiers): for every threshold, the share of requests sent to
 * the strong tier and the right answers that buys. RouteLLM's metrics [1]:
 *
 * - PGR (performance gap recovered) = (router − all fast) / (all strong − all fast);
 * - CPT(x) = the smallest strong share whose PGR reaches x (random routing: x itself);
 * - APGR = the area under PGR against strong share (random routing: 0.5).
 *
 * A threshold sends every item scoring at or above it to strong, so the
 * points are the distinct scores. APGR joins them with straight lines, which
 * is what breaking ties at random would give on average; CPT uses the points
 * only, because a threshold in config always sits on one.
 *
 * [1] Ong et al., "RouteLLM: Learning to Route LLMs with Preference Data", 2024.
 */

export interface CurveItem {
  id: string;
  score: number;
  fastRight: boolean;
  strongRight: boolean;
  /** What answering it cost on each tier (any unit, the same for both), and how long it took. */
  fastCost: number;
  strongCost: number;
  fastMs: number;
  strongMs: number;
}

export interface CurvePoint {
  /** Items scoring at or above this go strong. Infinity: none do. */
  threshold: number;
  strongCount: number;
  strongShare: number;
  right: number;
  quality: number;
  /** Undefined when the strong tier is no better than the fast one: there is no gap to recover. */
  pgr: number | undefined;
  meanCost: number;
  meanMs: number;
}

export interface Curve {
  n: number;
  allFast: number;
  allStrong: number;
  /** Strong only where fast was wrong and strong right: the best any scorer could do. */
  oracle: number;
  /** Ordered from no item strong to every item strong. */
  points: CurvePoint[];
  apgr: number | undefined;
  /** The smallest strong share reaching PGR 50% and 80%, or undefined if none does. */
  cpt50: number | undefined;
  cpt80: number | undefined;
}

/** The result of routing at one threshold. */
export function pointAt(items: readonly CurveItem[], threshold: number): CurvePoint {
  const n = items.length;
  if (n === 0) throw new Error("no items");
  let strongCount = 0;
  let right = 0;
  let cost = 0;
  let ms = 0;
  for (const item of items) {
    const strong = item.score >= threshold;
    if (strong) strongCount += 1;
    if (strong ? item.strongRight : item.fastRight) right += 1;
    cost += strong ? item.strongCost : item.fastCost;
    ms += strong ? item.strongMs : item.fastMs;
  }
  const fast = items.filter((item) => item.fastRight).length;
  const strongAll = items.filter((item) => item.strongRight).length;
  const gap = strongAll - fast;
  return {
    threshold,
    strongCount,
    strongShare: strongCount / n,
    right,
    quality: right / n,
    pgr: gap > 0 ? (right - fast) / gap : undefined,
    meanCost: cost / n,
    meanMs: ms / n,
  };
}

export function routingCurve(items: readonly CurveItem[]): Curve {
  const n = items.length;
  if (n === 0) throw new Error("no items");
  const thresholds = [Infinity, ...[...new Set(items.map((item) => item.score))].sort((a, b) => b - a)];
  const points = thresholds.map((threshold) => pointAt(items, threshold));
  const allFast = items.filter((item) => item.fastRight).length / n;
  const allStrong = items.filter((item) => item.strongRight).length / n;
  const oracle = items.filter((item) => item.fastRight || item.strongRight).length / n;
  let apgr: number | undefined;
  if (points.every((point) => point.pgr !== undefined)) {
    apgr = 0;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1] as CurvePoint, points[i] as CurvePoint];
      apgr += ((b.strongShare - a.strongShare) * ((a.pgr as number) + (b.pgr as number))) / 2;
    }
  }
  const cpt = (target: number) => points.find((point) => point.pgr !== undefined && point.pgr >= target - 1e-9)?.strongShare;
  return { n, allFast, allStrong, oracle, points, apgr, cpt50: cpt(0.5), cpt80: cpt(0.8) };
}
