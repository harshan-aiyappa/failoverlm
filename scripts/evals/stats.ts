/**
 * The statistics behind the eval reports (S5, S7): small samples, so
 * intervals and exact tests, never a bare percentage.
 */

/** 95% Wilson interval for k of n. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = k / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  // Clamped: at k = 0 or k = n, rounding can put the bound a hair outside 0–1 (and print as -0%).
  return [Math.max(0, (centre - spread) / scale), Math.min(1, (centre + spread) / scale)];
}

/** Exact two-sided McNemar p-value from the discordant pairs. */
export function mcnemar(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  let tail = 0;
  for (let i = 0; i <= Math.min(onlyA, onlyB); i++) tail += choose(n, i) / 2 ** n;
  return Math.min(1, 2 * tail);
}
function choose(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}
