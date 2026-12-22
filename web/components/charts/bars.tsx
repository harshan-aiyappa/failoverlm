"use client";
import type { EChartsCoreOption } from "echarts/core";
import { useCallback } from "react";
import { EChart } from "./echart";
import { esc, type ChartTheme } from "./theme";

export interface Bar {
  label: string;
  value: number;
}

/**
 * Magnitude by category: horizontal bars (long labels read left to right), at most 24 px thick,
 * square at the baseline and rounded 4 px at the tip, one number at the tip. One series, one colour.
 */
export function Bars({ bars, format, label, tone }: { bars: Bar[]; format: (value: number) => string; label: string; tone?: "failover" | "bad" | "warn" }) {
  const build = useCallback(
    (theme: ChartTheme): EChartsCoreOption => ({
      animation: theme.motion,
      animationDuration: 700,
      animationEasing: "cubicOut",
      animationDurationUpdate: 400,
      animationEasingUpdate: "cubicInOut",
      aria: { enabled: true },
      textStyle: { fontFamily: theme.font, color: theme.ink2 },
      grid: { left: 8, right: 56, top: 4, bottom: 4 },
      tooltip: {
        trigger: "item",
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
        axisLabel: { color: theme.ink2, fontSize: 11, width: 210, overflow: "truncate" },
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
  return <EChart build={build} height={Math.max(72, bars.length * 34 + 16)} label={label} />;
}
