import { motionReduced } from "@/lib/motion";

/** Chart colours and inks, read from the design tokens so charts follow the theme. */
export interface ChartTheme {
  /** The categorical slots, 1 to 5 (6, 7 and 8 read as good, failover and error here, so categories don't use them). */
  series: string[];
  /** One series that names no model or route (requests by outcome): quieter than any category. */
  neutral: string;
  surface: string;
  grid: string;
  axis: string;
  ink: string;
  ink2: string;
  good: string;
  bad: string;
  warn: string;
  failover: string;
  popover: string;
  border: string;
  font: string;
  /** False under prefers-reduced-motion or the console's Reduce motion: charts then draw without animating. */
  motion: boolean;
}

export function readChartTheme(element: Element = document.documentElement): ChartTheme {
  const style = getComputedStyle(element);
  const v = (name: string) => style.getPropertyValue(name).trim();
  return {
    series: [1, 2, 3, 4, 5].map((n) => v(`--chart-${n}`)),
    neutral: v("--chart-neutral"),
    surface: v("--chart-surface"),
    grid: v("--chart-grid"),
    axis: v("--chart-axis"),
    ink: v("--chart-ink"),
    ink2: v("--chart-ink-2"),
    good: v("--good"),
    bad: v("--bad"),
    warn: v("--warn"),
    failover: v("--failover"),
    popover: v("--popover"),
    border: v("--border"),
    font: getComputedStyle(document.body).fontFamily,
    motion: !motionReduced(),
  };
}

/** Labels from Prometheus are data: escaped before they go into tooltip HTML. */
export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
