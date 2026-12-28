import type { Line } from "@/components/charts/time-series";
import type { Bar } from "@/components/charts/bars";
import type { Breakdown, Series } from "./contracts";
import { shortLabel } from "./labels";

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
  // Named in plain words (labels.ts); the key, and so the colour, stays the raw value.
  const lines: Line[] = kept.map((s) => {
    const name = shortLabel(label, s.key);
    return { key: s.key, name, ...(name !== s.key ? { raw: s.key } : {}), points: s.points, tone: tones[s.key] };
  });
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

/**
 * A breakdown → bars, labelled by the given labels joined with " · " in plain words (the raw values are
 * kept for the table view), biggest first, zeros dropped. Equal values sort by label, so bars don't swap
 * places between renders. Past `limit` bars the rest fold into one "Other (n)" bar instead of vanishing.
 */
export function toBars(rows: Breakdown | undefined, labels: string[], limit = 12): Bar[] {
  if (rows === undefined) return [];
  const bars = rows
    .filter((row) => row.value > 0)
    .map((row) => {
      const raw = labels.map((l) => row.labels[l] ?? "–").join(" · ");
      const label = labels.map((l) => shortLabel(l, row.labels[l] ?? "–")).join(" · ");
      return { label, ...(label !== raw ? { raw } : {}), value: row.value };
    })
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  if (bars.length <= limit) return bars;
  const kept = bars.slice(0, limit - 1);
  const rest = bars.slice(limit - 1);
  return [...kept, { label: `Other (${rest.length})`, value: rest.reduce((total, bar) => total + bar.value, 0) }];
}
