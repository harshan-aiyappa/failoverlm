/**
 * The cost-versus-quality chart (S7): one dot per model, accuracy against cost
 * per 1,000 runs, with each accuracy's 95% interval as a vertical bar.
 *
 * A static SVG for the measurement record: light and dark both selected
 * (prefers-color-scheme), a legend and a direct label per model, a native
 * tooltip per dot, and the same numbers in the record's table.
 * Colours: slots 1-3 of the validated categorical palette, which pass every
 * check with all pairs in view, in both modes.
 */

export interface ModelPoint {
  /** Shown in the legend, the label and the tooltip. */
  name: string;
  /** Dollars per 1,000 runs at the reference price. */
  costPer1k: number;
  /** Runs right, of runs. */
  right: number;
  runs: number;
  /** 95% interval for right / runs, as fractions. */
  interval: [number, number];
  /** Median ms per run, as the caller waited. */
  p50Ms: number;
}

export interface ChartText {
  title: string;
  /** One or two lines under the title. */
  subtitle: string[];
  xLabel: string;
  yLabel: string;
}

const WIDTH = 680;
const HEIGHT = 460;
const PLOT = { left: 64, right: 500, top: 140, bottom: 396 };
const SLOTS = 3;

export function costQualitySvg(points: readonly ModelPoint[], text: ChartText): string {
  if (points.length > SLOTS) throw new Error(`at most ${SLOTS} models on one chart: past three, the colours can't all be told apart`);
  const xMax = niceMax(Math.max(...points.map((point) => point.costPer1k), 0.0001));
  const x = (value: number) => PLOT.left + (value / xMax) * (PLOT.right - PLOT.left);
  const y = (fraction: number) => PLOT.bottom - fraction * (PLOT.bottom - PLOT.top);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((share) => share * xMax);
  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  // A label sits right of its dot, or left when the right would run across another model's interval bar.
  // Labels on the same side that would overlap are spread apart and joined to their dot by a leader.
  const marks = points.map((point, slot) => ({ point, slot, cx: x(point.costPer1k), cy: y(point.right / point.runs), top: y(point.interval[1]), bottom: y(point.interval[0]) }));
  const labels = marks.map((mark) => {
    const width = Math.max(mark.point.name.length * 7.6, detailText(mark.point).length * 6.4);
    const crosses = (from: number, to: number) =>
      marks.some((other) => other !== mark && other.cx + 8 >= from && other.cx - 8 <= to && other.bottom >= mark.cy - 16 && other.top <= mark.cy + 18);
    const side: "right" | "left" = crosses(mark.cx + 12, mark.cx + 16 + width) && !crosses(mark.cx - 16 - width, mark.cx - 12) ? "left" : "right";
    return { ...mark, side, y: mark.cy };
  });
  for (const side of ["right", "left"] as const) {
    const column = labels.filter((label) => label.side === side).sort((a, b) => a.y - b.y);
    for (let i = 1; i < column.length; i++) {
      const above = column[i - 1] as (typeof column)[number];
      const here = column[i] as (typeof column)[number];
      if (here.y - above.y < 34) here.y = above.y + 34;
    }
  }

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" role="img" aria-labelledby="t d">`,
    `<title id="t">${esc(text.title)}</title>`,
    `<desc id="d">${esc(points.map((point) => `${point.name}: ${point.right} of ${point.runs} right, $${money(point.costPer1k)} per 1,000 runs, median ${seconds(point.p50Ms)}`).join(". "))}</desc>`,
    `<style>
  svg { --surface: #ffffff; --ink: #191919; --ink-2: #666666; --grid: #e7e7e7; --axis: #c2c2c2; --s1: #257de0; --s2: #f47230; --s3: #00b894;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  @media (prefers-color-scheme: dark) {
    svg { --surface: #191919; --ink: #efefef; --ink-2: #9c9c9c; --grid: #303030; --axis: #474747; --s1: #338ced; --s2: #e76624; --s3: #00a888; }
  }
  .bg { fill: var(--surface); } .title { fill: var(--ink); font-size: 17px; font-weight: 600; }
  .sub, .tick, .axis-title, .legend, .detail { fill: var(--ink-2); font-size: 12px; } .tick { font-variant-numeric: tabular-nums; }
  .name { fill: var(--ink); font-size: 13px; font-weight: 600; } .grid { stroke: var(--grid); stroke-width: 1; } .axis { stroke: var(--axis); stroke-width: 1; }
  .leader { stroke: var(--ink-2); stroke-width: 1; } .ring { stroke: var(--surface); stroke-width: 2; }
  .c0 { fill: var(--s1); stroke: var(--s1); } .c1 { fill: var(--s2); stroke: var(--s2); } .c2 { fill: var(--s3); stroke: var(--s3); }
</style>`,
    `<rect class="bg" width="${WIDTH}" height="${HEIGHT}" rx="8"/>`,
    `<text class="title" x="24" y="34">${esc(text.title)}</text>`,
    ...text.subtitle.map((line, i) => `<text class="sub" x="24" y="${56 + i * 17}">${esc(line)}</text>`),
  );

  // Legend: a swatch and a name per model, in slot order.
  let legendX = 24;
  for (const [slot, point] of points.entries()) {
    parts.push(`<circle class="c${slot}" cx="${legendX + 5}" cy="${98}" r="5"/><text class="legend" x="${legendX + 15}" y="${102}">${esc(point.name)}</text>`);
    legendX += 30 + point.name.length * 7;
  }

  for (const tick of yTicks) {
    parts.push(`<line class="grid" x1="${PLOT.left}" x2="${PLOT.right}" y1="${y(tick)}" y2="${y(tick)}"/>`);
    parts.push(`<text class="tick" x="${PLOT.left - 8}" y="${y(tick) + 4}" text-anchor="end">${Math.round(tick * 100)}%</text>`);
  }
  for (const tick of xTicks) parts.push(`<text class="tick" x="${x(tick)}" y="${PLOT.bottom + 18}" text-anchor="middle">$${money(tick)}</text>`);
  parts.push(`<line class="axis" x1="${PLOT.left}" x2="${PLOT.right}" y1="${PLOT.bottom}" y2="${PLOT.bottom}"/>`);
  parts.push(`<text class="axis-title" x="${(PLOT.left + PLOT.right) / 2}" y="${PLOT.bottom + 44}" text-anchor="middle">${esc(text.xLabel)}</text>`);
  parts.push(`<text class="axis-title" x="${PLOT.left - 48}" y="${PLOT.top - 16}">${esc(text.yLabel)}</text>`);

  for (const { point, slot, cx, cy, side, y: labelY } of labels) {
    const [low, high] = point.interval;
    parts.push(
      `<g><title>${esc(`${point.name}: ${point.right} of ${point.runs} right (${pct(low)}–${pct(high)}), $${money(point.costPer1k)} per 1,000 runs, median ${seconds(point.p50Ms)}`)}</title>`,
      `<line class="c${slot}" x1="${cx}" x2="${cx}" y1="${y(low)}" y2="${y(high)}" stroke-width="2" stroke-linecap="round"/>`,
      `<line class="c${slot}" x1="${cx - 5}" x2="${cx + 5}" y1="${y(low)}" y2="${y(low)}" stroke-width="2" stroke-linecap="round"/>`,
      `<line class="c${slot}" x1="${cx - 5}" x2="${cx + 5}" y1="${y(high)}" y2="${y(high)}" stroke-width="2" stroke-linecap="round"/>`,
      `<circle class="c${slot}" cx="${cx}" cy="${cy}" r="6"/><circle class="ring" cx="${cx}" cy="${cy}" r="7" fill="none"/>`,
      `<circle cx="${cx}" cy="${cy}" r="14" fill="transparent"/></g>`,
    );
    const sign = side === "right" ? 1 : -1;
    const labelX = cx + sign * 16;
    const anchor = side === "right" ? "start" : "end";
    if (Math.abs(labelY - cy) > 4) parts.push(`<line class="leader" x1="${cx + sign * 8}" y1="${cy}" x2="${labelX - sign * 4}" y2="${labelY - 4}"/>`);
    parts.push(
      `<text class="name" x="${labelX}" y="${labelY - 2}" text-anchor="${anchor}">${esc(point.name)}</text>`,
      `<text class="detail" x="${labelX}" y="${labelY + 13}" text-anchor="${anchor}">${esc(detailText(point))}</text>`,
    );
  }
  parts.push("</svg>");
  return parts.join("\n") + "\n";
}

function detailText(point: ModelPoint): string {
  return `${point.right}/${point.runs} right · median ${seconds(point.p50Ms)}`;
}

/** A round axis end at or above `value`: 1, 2, 2.5 or 5 times a power of ten. */
function niceMax(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

const pct = (fraction: number) => `${Math.round(fraction * 100)}%`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
function money(value: number): string {
  if (value === 0) return "0";
  return value >= 1 ? value.toFixed(2) : value >= 0.01 ? value.toFixed(3) : value.toFixed(4);
}
function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
