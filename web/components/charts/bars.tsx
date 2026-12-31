"use client";
import type { EChartsCoreOption } from "echarts/core";
import { useCallback, useMemo } from "react";
import { colorSlots } from "@/lib/series";
import { describeBars } from "./describe";
import { EChart } from "./echart";
import { esc, type ChartTheme } from "./theme";

/** A bar chart's height for n bars: 28 px a bar, never under 72 px. */
export function barsHeight(n: number): number {
  return Math.max(72, n * 28 + 16);
}

export interface Bar {
  label: string;
  /** The machine values behind a plain label, for the table view. */
  raw?: string;
  value: number;
  /** The model or route the bar belongs to: its colour then matches that key's lines on the page. */
  key?: string;
}

/**
 * Room for bar labels: 40% of a phone-width chart, half of a wider one, at most 280 px, so a desktop
 * label reads whole instead of cutting off beside empty space. 0 (not measured yet) gets 210 px.
 */
export function labelWidth(chartWidth: number): number {
  return chartWidth <= 0 ? 210 : Math.min(280, Math.round(chartWidth * (chartWidth < 480 ? 0.4 : 0.5)));
}

/**
 * The colour of each bar: the tone when there is one; else the bar's key in the page's colour order
 * (so a model's bar matches its line); else the neutral. A single series that names no model or route
 * stays quiet rather than taking the first category colour, which sits next to the signal cyan.
 */
export function barColors(bars: Bar[], theme: ChartTheme, tone?: "failover" | "bad" | "warn", colorKeys?: string[]): string[] {
  if (tone !== undefined) return bars.map(() => theme[tone]);
  const keys = [...new Set(bars.flatMap((bar) => (bar.key === undefined ? [] : [bar.key])))];
  const slots = colorSlots(keys, colorKeys ?? keys, theme.series.length);
  return bars.map((bar) => {
    const slot = bar.key === undefined ? null : slots[keys.indexOf(bar.key)];
    return slot === null || slot === undefined ? theme.neutral : (theme.series[slot] as string);
  });
}

/**
 * Magnitude by category: horizontal bars (long labels read left to right), at most 16 px thick,
 * square at the baseline and rounded 3 px at the tip, one number at the tip.
 */
export function Bars({
  bars,
  format,
  label,
  tone,
  colorKeys,
}: {
  bars: Bar[];
  format: (value: number) => string;
  label: string;
  tone?: "failover" | "bad" | "warn";
  /** The page's colour order for the bars' keys (lib/series.ts modelOrder). */
  colorKeys?: string[];
}) {
  const build = useCallback(
    (theme: ChartTheme, width: number): EChartsCoreOption => {
      const colors = barColors(bars, theme, tone, colorKeys);
      return {
        animation: theme.motion,
        animationDuration: 450,
        animationEasing: "cubicOut",
        animationDurationUpdate: 400,
        animationEasingUpdate: "cubicInOut",
        // The text alternative is ours (describeBars), on the container; ECharts' own would replace it.
        aria: { enabled: false },
        textStyle: { fontFamily: theme.font, color: theme.ink2 },
        grid: { left: 8, right: 56, top: 4, bottom: 4 },
        tooltip: {
          trigger: "item",
          confine: true,
          backgroundColor: theme.popover,
          borderColor: theme.border,
          textStyle: { color: theme.ink, fontSize: 12 },
          formatter: (params: unknown) => {
            const p = params as { name: string; value: number };
            return `<strong style="font-variant-numeric:tabular-nums">${esc(format(p.value))}</strong> <span style="color:${theme.ink2}">${esc(p.name)}</span>`;
          },
        },
        xAxis: { type: "value", show: false },
        yAxis: {
          type: "category",
          inverse: true,
          data: bars.map((bar) => bar.label),
          axisLine: { lineStyle: { color: theme.axis } },
          axisTick: { show: false },
          // Labels get at most 40% of the chart: on a phone they took 270 of 326 px and the top bar lost its value.
          axisLabel: { color: theme.ink2, fontSize: 11, width: labelWidth(width), overflow: "truncate" },
        },
        series: [
          {
            type: "bar",
            barMaxWidth: 16,
            barCategoryGap: "45%",
            itemStyle: { borderRadius: [0, 3, 3, 0] },
            label: { show: true, position: "right", color: theme.ink, fontSize: 11, formatter: (p: { value: number }) => format(p.value) },
            data: bars.map((bar, n) => ({ value: bar.value, itemStyle: { color: colors[n] } })),
          },
        ],
      };
    },
    [bars, format, tone, colorKeys],
  );
  const description = useMemo(() => describeBars(label, bars, format), [label, bars, format]);
  return <EChart build={build} height={barsHeight(bars.length)} label={description} />;
}
