import type { Bar } from "./bars";
import type { Line } from "./time-series";

/** How many lines or bars a description names before it says "and N more". */
const NAMED = 6;

function andMore(total: number): string {
  return total > NAMED ? `, and ${total - NAMED} more` : "";
}

/**
 * A line chart's text alternative, built from its data: what it shows, each line's latest value and
 * the peak. A screen reader hears the numbers a sighted reader takes from the plot; the table view
 * has every point.
 */
export function describeLines(label: string, lines: Line[], format: (value: number) => string): string {
  const plotted = lines.filter((line) => line.points.some(([, v]) => v !== null));
  if (plotted.length === 0) return `${label}: no data in this window.`;
  const latest = plotted.map((line) => {
    const last = line.points.findLast(([, v]) => v !== null);
    return `${line.name} ${format(last?.[1] ?? 0)}`;
  });
  let peak: { name: string; value: number } | null = null;
  for (const line of plotted) {
    for (const [, v] of line.points) if (v !== null && (peak === null || v > peak.value)) peak = { name: line.name, value: v };
  }
  const count = plotted.length === 1 ? "1 line" : `${plotted.length} lines`;
  const peakText = peak === null ? "" : ` Peak: ${plotted.length === 1 ? "" : `${peak.name} `}${format(peak.value)}.`;
  return `${label}: line chart, ${count}. Latest: ${latest.slice(0, NAMED).join("; ")}${andMore(latest.length)}.${peakText} The table view lists every value.`;
}

/** A bar chart's text alternative: each bar and its value, largest first. */
export function describeBars(label: string, bars: Bar[], format: (value: number) => string): string {
  if (bars.length === 0) return `${label}: no data in this window.`;
  const sorted = [...bars].sort((a, b) => b.value - a.value);
  const count = bars.length === 1 ? "1 bar" : `${bars.length} bars`;
  return `${label}: bar chart, ${count}, largest first: ${sorted
    .slice(0, NAMED)
    .map((bar) => `${bar.label} ${format(bar.value)}`)
    .join("; ")}${andMore(bars.length)}. The table view lists every value.`;
}
