import type { Line } from "@/components/charts/time-series";
import type { Bar } from "@/components/charts/bars";
import type { Breakdown, Series } from "./contracts";

const MAX_LINES = 8;

/**
 * Prometheus series → chart lines, named by one label. Past eight series the rest fold into
 * "Other" (summed), never a ninth colour. Sorted by name, so colours stay put between refreshes.
 */
export function toLines(series: Series | undefined, label: string, tones: Record<string, Line["tone"]> = {}): Line[] {
  if (series === undefined) return [];
  const named = series
    .map((s) => ({ key: s.labels[label] ?? "(none)", points: s.points }))
    // A series with no sample in the window would be a legend entry with nothing behind it.
    .filter((s) => s.points.some(([, v]) => v !== null))
    .sort((a, b) => a.key.localeCompare(b.key));
  const kept = named.slice(0, MAX_LINES - (named.length > MAX_LINES ? 1 : 0));
  const rest = named.slice(kept.length);
  const lines: Line[] = kept.map((s) => ({ key: s.key, name: s.key, points: s.points, tone: tones[s.key] }));
  if (rest.length > 0) {
    const points = (rest[0]?.points ?? []).map(([t], i) => {
      const values = rest.map((s) => s.points[i]?.[1]).filter((v): v is number => typeof v === "number");
      return [t, values.length === 0 ? null : values.reduce((a, b) => a + b, 0)] as [number, number | null];
    });
    lines.push({ key: "__other", name: `Other (${rest.length})`, points });
  }
  return lines;
}

/** True when a set of lines has at least one real point. */
export function hasPoints(lines: Line[]): boolean {
  return lines.some((line) => line.points.some(([, v]) => v !== null));
}

/** A breakdown → bars, labelled by the given labels joined with " · ", biggest first, zeros dropped. */
export function toBars(rows: Breakdown | undefined, labels: string[], limit = 12): Bar[] {
  if (rows === undefined) return [];
  return rows
    .filter((row) => row.value > 0)
    .map((row) => ({ label: labels.map((l) => row.labels[l] ?? "–").join(" · "), value: row.value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}
