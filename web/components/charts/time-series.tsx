"use client";
import type { EChartsCoreOption } from "echarts/core";
import { useCallback, useMemo } from "react";
import { chartTime } from "@/lib/format";
import { colorSlots } from "@/lib/series";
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
  /** A status series (good, bad) takes its status colour, an excluded one the neutral; others take the categorical order. */
  tone?: "good" | "bad" | "warn" | "failover" | "neutral";
  /** Lines of one tone (the failover violet) told apart by their stroke; the legend draws the same stroke. */
  dash?: Dash;
}

export type Dash = "solid" | "dashed" | "dotted" | "dashDot" | "long";
const DASH_STROKE: Record<Dash, "solid" | number[]> = { solid: "solid", dashed: [6, 4], dotted: [2, 3], dashDot: [8, 3, 2, 3], long: [12, 4] };
const DASH_ICON: Record<Dash, string> = {
  solid: "path://M0,4 L16,4 L16,6 L0,6 Z",
  dashed: "path://M0,4 L6,4 L6,6 L0,6 Z M10,4 L16,4 L16,6 L10,6 Z",
  dotted: "path://M0,4 L2,4 L2,6 L0,6 Z M5,4 L7,4 L7,6 L5,6 Z M10,4 L12,4 L12,6 L10,6 Z M14,4 L16,4 L16,6 L14,6 Z",
  dashDot: "path://M0,4 L7,4 L7,6 L0,6 Z M10,4 L12,4 L12,6 L10,6 Z M14,4 L16,4 L16,6 L14,6 Z",
  long: "path://M0,4 L11,4 L11,6 L0,6 Z M14,4 L16,4 L16,6 L14,6 Z",
};
/** A stroke for each of several lines that share one colour, in a fixed order. */
export const DASHES: Dash[] = ["solid", "dashed", "dotted", "dashDot", "long"];

/** Points with no neighbour on either side: a line can't draw them, so they get a dot of their own. */
export function isolatedPoints(points: [number, number | null][]): [number, number][] {
  return points.flatMap(([t, v], i): [number, number][] =>
    v !== null && (points[i - 1]?.[1] ?? null) === null && (points[i + 1]?.[1] ?? null) === null ? [[t, v]] : [],
  );
}

/** Rough width of a one-row legend: a 16 px swatch, a 5 px gap, about 6.6 px a character, 10 px between items. */
export function legendWidth(names: string[]): number {
  return names.reduce((total, name) => total + 16 + 5 + name.length * 6.6 + 10, 0);
}

const SPAN_DAYS = 36 * 3600;
/** A time label: hours and minutes, 24-hour like the tables; the day and month when the window spans days. */
export function timeLabel(ms: number, spanSeconds: number): string {
  return chartTime(ms, spanSeconds > SPAN_DAYS ? "day" : "minute");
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
    (theme: ChartTheme, width: number): EChartsCoreOption => {
      // The colour follows the key's place in the page's order (lib/series.ts colorSlots), never its rank here.
      const slots = colorSlots(
        lines.map((line) => line.key),
        colorKeys ?? lines.map((line) => line.key),
        theme.series.length,
      );
      const colorOf = (line: Line, n: number): string => {
        if (line.tone !== undefined) return theme[line.tone];
        const slot = slots[n];
        return slot === null || slot === undefined ? theme.ink2 : (theme.series[slot] as string);
      };
      const multi = lines.length > 1;
      // A plain legend when four names or fewer fit on one row; past that, one row that pages, so it never runs into the plot.
      const plain = lines.length <= 4 && (width <= 0 || legendWidth(lines.map((line) => line.name)) <= width);
      const times = lines.flatMap((line) => line.points.map(([t]) => t));
      const span = times.length === 0 ? 0 : Math.max(...times) - Math.min(...times);
      return {
        animation: theme.motion,
        animationDuration: 450,
        animationEasing: "cubicOut",
        animationDurationUpdate: 400,
        animationEasingUpdate: "cubicInOut",
        // The text alternative is ours (describeLines), on the container; ECharts' own would replace it.
        aria: { enabled: false },
        textStyle: { fontFamily: theme.font, color: theme.ink2 },
        // 24 px on the right, so the last time label isn't cut off at the edge.
        grid: { left: 8, right: 24, top: multi ? 36 : 12, bottom: 8 },
        legend: multi
          ? {
              type: plain ? "plain" : "scroll",
              // A legend that hides a series on click is a mouse-only control (WCAG 2.1.1); the
              // table view is the way to read one series.
              selectedMode: false,
              top: 0,
              left: 0,
              right: 0,
              pageIconColor: theme.ink2,
              pageIconInactiveColor: theme.grid,
              pageTextStyle: { color: theme.ink2 },
              itemWidth: 16,
              itemHeight: 6,
              textStyle: { color: theme.ink2, fontSize: 12 },
              data: lines.map((line) => ({ name: line.name, icon: DASH_ICON[line.dash ?? "solid"] })),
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
            // Only the lines: an isolated point's dot is a second series with the same name.
            const items = (params as { axisValue: number; seriesName: string; seriesType: string; value: [number, number | null]; color: string }[]).filter(
              (item) => item.seriesType === "line",
            );
            // On a time axis the value is already in milliseconds. "28 Dec, 13:05", as the tables write it.
            const time = chartTime(items[0]?.axisValue ?? 0, "both");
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
          axisLabel: { color: theme.ink2, fontSize: 11, hideOverlap: true, formatter: (value: number) => timeLabel(value, span) },
          splitLine: { show: false },
        },
        yAxis: {
          type: "value",
          axisLabel: { color: theme.ink2, fontSize: 11, formatter: (value: number) => format(value) },
          splitLine: { lineStyle: { color: theme.grid, width: 1, type: "solid" } },
        },
        series: [
          ...lines.map((line, n) => ({
            name: line.name,
            type: "line",
            showSymbol: false,
            symbolSize: 8,
            connectNulls: false,
            lineStyle: { width: 2, cap: "round", join: "round", type: DASH_STROKE[line.dash ?? "solid"] },
            color: colorOf(line, n),
            areaStyle: area ? { opacity: 0.1 } : undefined,
            emphasis: { focus: "series" },
            // ECharts' time axis takes milliseconds.
            data: line.points.map(([t, v]) => [t * 1000, v]),
          })),
          // A point between two gaps draws as nothing on a line, so it gets a 5 px dot in the line's colour.
          ...lines.flatMap((line, n) => {
            const lone = isolatedPoints(line.points);
            return lone.length === 0
              ? []
              : [{ name: line.name, type: "scatter", symbol: "circle", symbolSize: 5, color: colorOf(line, n), silent: true, z: 3, data: lone.map(([t, v]) => [t * 1000, v]) }];
          }),
        ],
      };
    },
    [lines, format, area, colorKeys],
  );
  const description = useMemo(() => describeLines(label, lines, format), [label, lines, format]);
  return <EChart build={build} height={height} label={description} />;
}
