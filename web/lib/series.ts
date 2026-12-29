import type { Line } from "@/components/charts/time-series";
import type { Bar } from "@/components/charts/bars";
import type { Breakdown, RouteView, Series } from "./contracts";
import { shortLabel } from "./labels";

/** Categorical colour slots a chart may use (globals.css: the rest read as statuses); past this, series fold into "Other". */
export const SLOTS = 5;
/** The key of the folded "Other" series: drawn neutral, never in a category's colour. */
export const OTHER = "__other";

/**
 * Models in the order the routes try them (each route's targets, routes in config order), once each.
 * This is the colour order for every chart keyed by model, so primary is the same colour on every
 * page, whichever models have data in the window.
 */
export function modelOrder(routes: Pick<RouteView, "targets">[] | undefined): string[] {
  return [...new Set((routes ?? []).flatMap((route) => route.targets.map((target) => target.model)))];
}

/** Routes in config order: the colour order for charts keyed by route. */
export function routeOrder(routes: Pick<RouteView, "name">[] | undefined): string[] {
  return (routes ?? []).map((route) => route.name);
}

/**
 * Colour slots (0-based) for one chart's keys. A key in `order` keeps its place there, so it has the
 * same colour on every chart whatever else is shown. A key that isn't (a model since taken out of the
 * config, still in the window) takes the last slot this chart leaves free, away from the slots the
 * order fills first. "Other" and anything past the free slots get null: drawn neutral.
 */
export function colorSlots(keys: string[], order: string[], slots = SLOTS): (number | null)[] {
  const fixed = keys.map((key) => {
    const at = order.indexOf(key);
    return at >= 0 && at < slots ? at : null;
  });
  const used = new Set(fixed.filter((slot): slot is number => slot !== null));
  return keys.map((key, n) => {
    if (key === OTHER) return null;
    const own = fixed[n];
    if (own !== null && own !== undefined) return own;
    for (let slot = slots - 1; slot >= 0; slot--) {
      if (!used.has(slot)) {
        used.add(slot);
        return slot;
      }
    }
    return null;
  });
}

/** Keys in `order` first, in that order; the rest by name. */
function byOrder(order: string[]) {
  const rank = (key: string) => {
    const at = order.indexOf(key);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  return (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
}

/**
 * Prometheus series → chart lines, named by one label. Past five series the rest fold into "Other"
 * (summed), never a sixth colour. Lines follow `order` (the chart's colour order), then names, so
 * the legend reads in route order and stays put between refreshes; folding keeps the ordered ones.
 */
export function toLines(series: Series | undefined, label: string, tones: Record<string, Line["tone"]> = {}, order: string[] = []): Line[] {
  if (series === undefined) return [];
  const sort = byOrder(order);
  const named = series
    .map((s) => ({ key: s.labels[label] ?? "(none)", points: s.points }))
    // A series with no sample in the window would be a legend entry with nothing behind it.
    .filter((s) => s.points.some(([, v]) => v !== null))
    .sort((a, b) => sort(a.key, b.key));
  const kept = named.slice(0, SLOTS - (named.length > SLOTS ? 1 : 0));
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
    lines.push({ key: OTHER, name: `Other (${rest.length})`, points });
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
 * `colorBy` names the label whose value colours each bar (the model), so a model's bars match its lines.
 */
export function toBars(rows: Breakdown | undefined, labels: string[], { limit = 12, colorBy }: { limit?: number; colorBy?: string } = {}): Bar[] {
  if (rows === undefined) return [];
  // Rows that differ only in a label left out here are one bar: their values add up, so a category
  // never appears twice (Routing names route and reason, not the method behind them).
  const merged = new Map<string, Bar>();
  for (const row of rows) {
    if (row.value <= 0) continue;
    const raw = labels.map((l) => row.labels[l] ?? "–").join(" · ");
    const seen = merged.get(raw);
    if (seen !== undefined) {
      seen.value += row.value;
      continue;
    }
    const label = labels.map((l) => shortLabel(l, row.labels[l] ?? "–")).join(" · ");
    const key = colorBy === undefined ? undefined : row.labels[colorBy];
    merged.set(raw, { label, ...(label !== raw ? { raw } : {}), ...(key !== undefined ? { key } : {}), value: row.value });
  }
  const bars = [...merged.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  if (bars.length <= limit) return bars;
  const kept = bars.slice(0, limit - 1);
  const rest = bars.slice(limit - 1);
  return [...kept, { label: `Other (${rest.length})`, value: rest.reduce((total, bar) => total + bar.value, 0) }];
}
