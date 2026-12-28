"use client";
import type { EChartsCoreOption } from "echarts/core";
import { useCallback, useMemo } from "react";
import { describeBars } from "./describe";
import { EChart } from "./echart";
import { esc, type ChartTheme } from "./theme";

/** A bar chart's height for n bars: 34 px a bar, never under 72 px. */
export function barsHeight(n: number): number {
  return Math.max(72, n * 34 + 16);
}

export interface Bar {
  label: string;
  /** The machine values behind a plain label, for the table view. */
  raw?: string;
  value: number;
}

/** Room for bar labels: 210 px, or 40% of a narrower chart. 0 (not measured yet) counts as wide. */
export function labelWidth(chartWidth: number): number {
  return chartWidth <= 0 ? 210 : Math.min(210, Math.round(chartWidth * 0.4));
}

/**
 * Magnitude by category: horizontal bars (long labels read left to right), at most 24 px thick,
 * square at the baseline and rounded 4 px at the tip, one number at the tip. One series, one colour.
 */
export function Bars({ bars, format, label, tone }: { bars: Bar[]; format: (value: number) => string; label: string; tone?: "failover" | "bad" | "warn" }) {
  const build = useCallback(
    (theme: ChartTheme, width: number): EChartsCoreOption => ({
      animation: theme.motion,
      animationDuration: 700,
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
          barMaxWidth: 24,
          barCategoryGap: "35%",
          color: tone === undefined ? theme.series[0] : theme[tone],
          itemStyle: { borderRadius: [0, 4, 4, 0] },
          label: { show: true, position: "right", color: theme.ink, fontSize: 11, formatter: (p: { value: number }) => format(p.value) },
          data: bars.map((bar) => bar.value),
        },
      ],
    }),
    [bars, format, tone],
  );
  const description = useMemo(() => describeBars(label, bars, format), [label, bars, format]);
  return <EChart build={build} height={barsHeight(bars.length)} label={description} />;
}
