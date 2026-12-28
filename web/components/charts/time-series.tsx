"use client";
import type { EChartsCoreOption } from "echarts/core";
import { useCallback, useMemo } from "react";
import { describeLines } from "./describe";
import { EChart } from "./echart";
import { esc, type ChartTheme } from "./theme";

export interface Line {
  /** Stable id: the colour follows it, never its rank. */
  key: string;
  name: string;
  /** The machine value behind a plain name, for the table view. */
  raw?: string;
  points: [number, number | null][];
  /** A status series (good, bad) takes its status colour; others take the categorical order. */
  tone?: "good" | "bad" | "warn" | "failover";
}

/**
 * Change over time: 2 px lines, no dots, a crosshair that snaps to the nearest time and lists every
 * series (value first, name after). A legend from two series up; one series is named by its card.
 */
export function TimeSeries({
  lines,
  format,
  height = 240,
  label,
  area = false,
  colorKeys,
}: {
  lines: Line[];
  format: (value: number) => string;
  height?: number;
  label: string;
  area?: boolean;
  /** The full set of keys, in fixed order, so a series keeps its colour when others drop out. */
  colorKeys?: string[];
}) {
  const build = useCallback(
    (theme: ChartTheme): EChartsCoreOption => {
      const order = colorKeys ?? lines.map((line) => line.key);
      const colorOf = (line: Line) =>
        line.tone !== undefined ? theme[line.tone] : (theme.series[Math.max(0, order.indexOf(line.key)) % theme.series.length] as string);
      const multi = lines.length > 1;
      return {
        animation: theme.motion,
        animationDuration: 700,
        animationEasing: "cubicOut",
        animationDurationUpdate: 400,
        animationEasingUpdate: "cubicInOut",
        // The text alternative is ours (describeLines), on the container; ECharts' own would replace it.
        aria: { enabled: false },
        textStyle: { fontFamily: theme.font, color: theme.ink2 },
        grid: { left: 8, right: 16, top: multi ? 36 : 12, bottom: 8 },
        legend: multi
          ? {
              // One row, paged when the names don't fit, so it never runs into the plot.
              type: "scroll",
              // A legend that hides a series on click is a mouse-only control (WCAG 2.1.1); the
              // table view is the way to read one series.
              selectedMode: false,
              top: 0,
              left: 0,
              right: 0,
              pageIconColor: theme.ink2,
              pageIconInactiveColor: theme.grid,
              pageTextStyle: { color: theme.ink2 },
              icon: "path://M0,4 L16,4 L16,6 L0,6 Z",
              itemWidth: 16,
              itemHeight: 6,
              textStyle: { color: theme.ink2, fontSize: 12 },
              data: lines.map((line) => line.name),
            }
          : { show: false },
        tooltip: {
          trigger: "axis",
          confine: true,
          backgroundColor: theme.popover,
          borderColor: theme.border,
          textStyle: { color: theme.ink, fontSize: 12 },
          axisPointer: { type: "line", lineStyle: { color: theme.axis, width: 1 } },
          formatter: (params: unknown) => {
            const items = params as { axisValue: number; seriesName: string; value: [number, number | null]; color: string }[];
            const time = new Date((items[0]?.axisValue ?? 0) * 1000).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" });
            const rows = items
              .map(
                (item) =>
                  `<div style="display:flex;align-items:center;gap:8px;justify-content:space-between"><span style="display:flex;align-items:center;gap:6px"><span style="width:12px;height:2px;background:${item.color};display:inline-block"></span><span style="color:${theme.ink2}">${esc(item.seriesName)}</span></span><strong style="font-variant-numeric:tabular-nums">${item.value[1] === null ? "no data" : esc(format(item.value[1]))}</strong></div>`,
              )
              .join("");
            return `<div style="min-width:160px"><div style="color:${theme.ink2};margin-bottom:4px">${esc(time)}</div>${rows}</div>`;
          },
        },
        xAxis: {
          type: "time",
          axisLine: { lineStyle: { color: theme.axis } },
          axisTick: { show: false },
          axisLabel: { color: theme.ink2, fontSize: 11, hideOverlap: true, formatter: (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) },
          splitLine: { show: false },
        },
        yAxis: {
          type: "value",
          axisLabel: { color: theme.ink2, fontSize: 11, formatter: (value: number) => format(value) },
          splitLine: { lineStyle: { color: theme.grid, width: 1, type: "solid" } },
        },
        series: lines.map((line) => ({
          name: line.name,
          type: "line",
          showSymbol: false,
          symbolSize: 8,
          connectNulls: false,
          lineStyle: { width: 2, cap: "round", join: "round" },
          color: colorOf(line),
          areaStyle: area ? { opacity: 0.1 } : undefined,
          emphasis: { focus: "series" },
          // ECharts' time axis takes milliseconds.
          data: line.points.map(([t, v]) => [t * 1000, v]),
        })),
      };
    },
    [lines, format, area, colorKeys],
  );
  const description = useMemo(() => describeLines(label, lines, format), [label, lines, format]);
  return <EChart build={build} height={height} label={description} />;
}
