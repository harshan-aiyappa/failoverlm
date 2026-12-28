"use client";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import type * as Setup from "./echarts-setup";
import { readChartTheme, type ChartTheme } from "./theme";

/**
 * The ECharts chunk, asked for once. It starts when this module loads in the browser, beside the page's
 * first data request: a chart mounts only once its data is in, and loading ECharts only then made the
 * two wait in turn.
 */
let setup: Promise<typeof Setup> | undefined;
const loadSetup = () => (setup ??= import("./echarts-setup"));
if (typeof window !== "undefined") void loadSetup();

/** Widths are passed on in 16 px steps: enough for a layout choice, without a rebuild per pixel of a drag. */
const step = (width: number) => Math.round(width / 16) * 16;

/**
 * Renders an ECharts option built from the current theme. The option is rebuilt when the theme
 * changes (dark is its own validated palette, not an automatic flip), and the chart follows its
 * container's width. `build` also gets that width, for choices that depend on it (bar label room).
 */
export function EChart({ build, height, label }: { build: (theme: ChartTheme, width: number) => EChartsCoreOption; height: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const { resolvedTheme } = useTheme();
  const [ready, setReady] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;
    void loadSetup().then(({ echarts }) => {
      if (disposed || ref.current === null) return;
      chart.current = echarts.init(ref.current, null, { renderer: "svg" });
      const host = ref.current;
      observer = new ResizeObserver(() => {
        chart.current?.resize();
        setWidth(step(host.clientWidth));
      });
      observer.observe(host);
      setWidth(step(host.clientWidth));
      setReady(true);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);

  // A new theme redraws from scratch; new data (a refetch) replaces the series in place, so lines
  // and bars move to their new values instead of drawing in again every 30 s.
  const drawnTheme = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!ready || chart.current === null || ref.current === null) return;
    const fresh = drawnTheme.current !== resolvedTheme;
    drawnTheme.current = resolvedTheme;
    chart.current.setOption(build(readChartTheme(), width), fresh ? { notMerge: true } : { replaceMerge: ["series"] });
  }, [build, ready, resolvedTheme, width]);

  // Escape dismisses a hover tooltip (WCAG 1.4.13): it can cover the plot, and nothing else closes it.
  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") chart.current?.dispatchAction({ type: "hideTip" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ready]);

  return <div ref={ref} role="img" aria-label={label} style={{ height }} className="w-full min-w-0" />;
}
