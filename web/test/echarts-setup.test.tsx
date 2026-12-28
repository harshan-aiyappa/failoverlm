import { render } from "@testing-library/react";
import type { EChartsCoreOption } from "echarts/core";
import { expect, it, vi } from "vitest";
import { Bars } from "@/components/charts/bars";
import { echarts } from "@/components/charts/echarts-setup";
import type { ChartTheme } from "@/components/charts/theme";
import { TimeSeries } from "@/components/charts/time-series";
import { perMinute } from "@/lib/format";

type Build = (theme: ChartTheme, width: number) => EChartsCoreOption;
const built: { build?: Build } = {};
vi.mock("@/components/charts/echart", () => ({
  EChart: ({ build }: { build: Build }) => {
    built.build = build;
    return null;
  },
}));

const theme = {
  series: ["#111111", "#222222", "#333333", "#444444", "#555555"],
  neutral: "#666666",
  ink: "#000000",
  ink2: "#333333",
  good: "#00aa00",
  bad: "#aa0000",
  warn: "#aaaa00",
  failover: "#aa00aa",
  axis: "#999999",
  grid: "#eeeeee",
  border: "#cccccc",
  popover: "#ffffff",
  surface: "#ffffff",
  font: "sans-serif",
  motion: false,
} satisfies ChartTheme;

/** Draws an option with the console's real ECharts setup and returns the series types it kept. */
function drawn(option: EChartsCoreOption): string[] {
  const chart = echarts.init(document.createElement("div"), null, { renderer: "svg", width: 600, height: 240 });
  chart.setOption(option);
  const kept = (chart.getOption().series as { type: string }[]).map((s) => s.type);
  chart.dispose();
  return kept;
}

// visual-24 in a real ECharts: a series type that isn't registered is dropped without an error, which
// is how the lone-point dots passed an option-level test and still never drew.
it("registers every series type the line chart asks for, lone-point dots included", () => {
  render(<TimeSeries lines={[{ key: "primary", name: "primary", points: [[0, null], [60, 5], [120, null], [180, 1], [240, 2]] }]} format={perMinute} label="Requests" />);
  const option = built.build?.(theme, 600) as EChartsCoreOption & { series: { type: string }[] };
  expect(option.series.map((s) => s.type)).toEqual(["line", "scatter"]);
  expect(drawn(option)).toEqual(["line", "scatter"]);
});

it("registers what the bar chart asks for", () => {
  render(<Bars bars={[{ label: "ok", value: 3 }]} format={perMinute} label="Outcomes" />);
  const option = built.build?.(theme, 600) as EChartsCoreOption & { series: { type: string }[] };
  expect(drawn(option)).toEqual(option.series.map((s) => s.type));
});
