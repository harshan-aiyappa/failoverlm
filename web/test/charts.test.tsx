import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import type { EChartsCoreOption } from "echarts/core";
import { describe, expect, it, vi } from "vitest";
import { Bars, barsHeight } from "@/components/charts/bars";
import type { ChartTheme } from "@/components/charts/theme";
import { isolatedPoints, TimeSeries, type Line } from "@/components/charts/time-series";
import { LogoMark } from "@/components/console/logo";
import { SourceBadge, StatusDot } from "@/components/console/source-badge";
import type { RouteView } from "@/lib/contracts";
import { perMinute } from "@/lib/format";
import { colorSlots, modelOrder, routeOrder, toBars, toLines } from "@/lib/series";

// The chart itself needs a real browser; here only the option each chart builds is checked.
type Build = (theme: ChartTheme, width: number) => EChartsCoreOption;
const built: { build?: Build } = {};
vi.mock("@/components/charts/echart", () => ({
  EChart: ({ build }: { build: Build }) => {
    built.build = build;
    return null;
  },
}));

/** Regression checks for the batch 4 (charts) findings of the v1.1 console review. */

const theme = {
  series: ["#s1", "#s2", "#s3", "#s4", "#s5"],
  neutral: "#neutral",
  ink: "#ink",
  ink2: "#ink2",
  good: "#good",
  bad: "#bad",
  warn: "#warn",
  failover: "#failover",
  axis: "#axis",
  grid: "#grid",
  border: "#border",
  popover: "#popover",
  surface: "#surface",
  font: "sans-serif",
  motion: false,
} satisfies ChartTheme;

const route = (name: string, models: string[]): RouteView => ({
  name,
  localOnly: true,
  maxOutputTokens: 512,
  deadlineMs: 30_000,
  personalData: "allowed",
  onRefusal: "stop",
  targets: models.map((model) => ({ provider: "fake", model, continuation: "prefill" })) as RouteView["targets"],
  tiers: null,
});
const routes = [route("relay", ["primary", "backup", "last-resort"]), route("relay-instruction", ["primary", "backup"])];

const line = (key: string, values: (number | null)[], extra: Partial<Line> = {}): Line => ({ key, name: key, points: values.map((v, i) => [1_798_000_000 + i * 60, v]), ...extra });

type Option = {
  series: { type: string; name: string; color?: string; data: unknown[]; barMaxWidth?: number }[];
  legend: { type?: string; show?: boolean };
  xAxis: { axisLabel: { formatter: (value: number) => string } };
  tooltip: { formatter: (params: unknown) => string };
};
function lineOption(lines: Line[], width = 900, colorKeys?: string[]): Option {
  render(<TimeSeries lines={lines} format={perMinute} label="test" colorKeys={colorKeys} />);
  return built.build?.(theme, width) as unknown as Option;
}

describe("visual-9: a chart's colour follows the model or route, not its rank", () => {
  it("orders models as the routes try them, once each, and routes as the config lists them", () => {
    expect(modelOrder(routes)).toEqual(["primary", "backup", "last-resort"]);
    expect(routeOrder(routes)).toEqual(["relay", "relay-instruction"]);
    expect(modelOrder(undefined)).toEqual([]);
  });

  it("keeps a key's slot whatever else is shown, and gives an unknown key the last free slot", () => {
    const order = ["primary", "backup", "last-resort"];
    expect(colorSlots(["backup"], order)).toEqual([1]);
    expect(colorSlots(["primary", "backup"], order)).toEqual([0, 1]);
    // "old-model" isn't in the config any more: it takes slot 5 (index 4), clear of the ordered slots.
    expect(colorSlots(["backup", "old-model"], order)).toEqual([1, 4]);
    expect(colorSlots(["__other", "primary"], order)).toEqual([null, 0]);
  });

  it("sorts lines in the colour order, so the legend reads primary, backup, last-resort", () => {
    const series = ["backup", "last-resort", "primary"].map((model) => ({ labels: { model }, points: [[0, 1]] as [number, number | null][] }));
    expect(toLines(series, "model", {}, modelOrder(routes)).map((l) => l.key)).toEqual(["primary", "backup", "last-resort"]);
  });

  it("draws each line in its key's colour, Other in the secondary ink and an excluded class in the neutral", () => {
    const option = lineOption([line("backup", [1, 2]), line("primary", [1, 2]), line("__other", [1, 1]), line("excluded", [0, 1], { tone: "neutral" })], 900, ["primary", "backup"]);
    const colors = Object.fromEntries(option.series.filter((s) => s.type === "line").map((s) => [s.name, s.color]));
    expect(colors).toEqual({ backup: "#s2", primary: "#s1", __other: "#ink2", excluded: "#neutral" });
  });

  it("colours bars by their model, matching the lines; bars that name no model stay neutral", () => {
    const rows = [
      { labels: { provider: "fake", model: "backup" }, value: 48 },
      { labels: { provider: "fake", model: "primary" }, value: 40 },
    ];
    const bars = toBars(rows, ["provider", "model"], { colorBy: "model" });
    expect(bars.map((b) => b.key)).toEqual(["backup", "primary"]);
    render(<Bars bars={bars} format={String} label="test" colorKeys={modelOrder(routes)} />);
    const option = built.build?.(theme, 600) as unknown as Option;
    expect(option.series[0]?.data).toEqual([
      { value: 48, itemStyle: { color: "#s2" } },
      { value: 40, itemStyle: { color: "#s1" } },
    ]);
  });
});

describe("visual-10: a single series that names no model is quiet, and bars are thinner", () => {
  it("draws outcome bars in the neutral, at most 16 px thick, 28 px a bar", () => {
    render(<Bars bars={[{ label: "chat · answered", value: 18 }]} format={String} label="test" />);
    const option = built.build?.(theme, 600) as unknown as Option;
    expect(option.series[0]?.data).toEqual([{ value: 18, itemStyle: { color: "#neutral" } }]);
    expect(option.series[0]?.barMaxWidth).toBe(16);
    expect(barsHeight(4)).toBe(4 * 28 + 16);
  });

  it("keeps the tone of a failover or budget chart", () => {
    render(<Bars bars={[{ label: "relay", value: 3, key: "relay" }]} format={String} label="test" tone="failover" />);
    expect((built.build?.(theme, 600) as unknown as Option).series[0]?.data).toEqual([{ value: 3, itemStyle: { color: "#failover" } }]);
  });
});

describe("visual-11 and visual-12: live is cyan, and only the sidebar's dots breathe", () => {
  it("draws a live source in the signal cyan, with a still dot", () => {
    const { container } = render(<SourceBadge source="prometheus" />);
    const badge = container.querySelector('[data-source="prometheus"]');
    expect(badge?.className).toContain("text-primary");
    expect(badge?.className).not.toContain("text-good");
    expect(badge?.querySelector(".bg-signal")).not.toBeNull();
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("draws a connected source cyan, and pings only when asked to", () => {
    const still = render(<StatusDot health="ok" label="connected" />).container;
    expect(still.querySelector(".bg-signal")).not.toBeNull();
    expect(still.querySelector(".bg-good")).toBeNull();
    expect(still.querySelector(".animate-ping-soft")).toBeNull();
    const pulsing = render(<StatusDot health="ok" label="connected" pulse />).container;
    expect(pulsing.querySelector(".animate-ping-soft")).not.toBeNull();
  });
});

describe("visual-14: time labels, legends and rates", () => {
  it("writes axis times on a 24-hour clock, and dates when the window spans days", () => {
    const at = new Date(2026, 11, 28, 15, 5).getTime() / 1000;
    const short = lineOption([line("a", [1, 2]), line("b", [1, 2])]);
    expect(short.xAxis.axisLabel.formatter(at * 1000)).toBe("15:05");
    const week = lineOption([{ key: "a", name: "a", points: [[at - 7 * 86_400, 1], [at, 2]] }]);
    expect(week.xAxis.axisLabel.formatter(at * 1000)).toBe("28 Dec");
  });

  it("puts the right time in the tooltip (the axis value is already in milliseconds)", () => {
    const at = new Date(2026, 11, 28, 13, 5).getTime();
    const option = lineOption([line("a", [1, 2])]);
    const html = option.tooltip.formatter([{ axisValue: at, seriesName: "a", seriesType: "line", value: [at, 2], color: "#s1" }]);
    expect(html).toContain("28 Dec, 13:05");
  });

  it("uses a plain legend for four names or fewer that fit, and a paged one past that", () => {
    const three = ["connection lost", "ended early", "stalled"].map((name) => line(name, [1, 2]));
    expect(lineOption(three, 900).legend.type).toBe("plain");
    expect(lineOption(three, 200).legend.type).toBe("scroll");
    expect(lineOption(["a", "b", "c", "d", "e"].map((key) => line(key, [1, 2])), 900).legend.type).toBe("scroll");
  });

  it("writes rates so that close axis ticks never read the same", () => {
    const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map(perMinute);
    expect(new Set(ticks).size).toBe(ticks.length);
    expect([0.05, 0.15, 2.7, 1284].map(perMinute)).toEqual(["0.05/min", "0.15/min", "2.7/min", "1,284/min"]);
  });
});

describe("visual-24: a point between two gaps still shows", () => {
  it("finds points with no neighbour on either side", () => {
    expect(isolatedPoints([[0, null], [60, 5], [120, null], [180, 1], [240, 2]])).toEqual([[60, 5]]);
    expect(isolatedPoints([[0, 3], [60, null]])).toEqual([[0, 3]]);
  });

  it("gives each one a 5 px dot in its line's colour, left out of the tooltip", () => {
    const option = lineOption([line("primary", [null, 5, null, 1, 2])], 900, ["primary"]);
    const dots = option.series.filter((s) => s.type === "scatter");
    expect(dots).toHaveLength(1);
    expect(dots[0]).toMatchObject({ name: "primary", color: "#s1", symbolSize: 5 });
    expect(dots[0]?.data).toHaveLength(1);
    const html = option.tooltip.formatter([
      { axisValue: 0, seriesName: "primary", seriesType: "line", value: [0, 5], color: "#s1" },
      { axisValue: 0, seriesName: "primary", seriesType: "scatter", value: [0, 5], color: "#s1" },
    ]);
    expect(html.match(/primary/g)).toHaveLength(1);
  });

  it("folds past five series, so no chart reaches the slots that read as statuses", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ labels: { model: `m${i}` }, points: [[0, 1]] as [number, number | null][] }));
    const lines = toLines(many, "model");
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)?.name).toBe("Other (3)");
  });
});

describe("visual-20: the mark tells the backdrop's story", () => {
  it("runs in signal cyan and carries on in failover violet after the break, without the pixel-wide stub", () => {
    const { container } = render(<LogoMark />);
    const svg = container.querySelector("svg");
    const strokes = [...(svg?.querySelectorAll("path") ?? [])].map((path) => path.getAttribute("stroke"));
    expect(strokes).toEqual(["var(--signal)", "var(--failover)"]);
    expect(svg?.querySelector("[stroke-opacity]")).toBeNull();
    // The tile is dark in both themes, so the mark reads the dark theme's tokens.
    expect(svg?.classList.contains("dark")).toBe(true);
  });

  it("does the same in the favicon, where the stub shows only from 20 px", () => {
    const icon = readFileSync(join(__dirname, "../app/icon.svg"), "utf8");
    expect(icon).toMatch(/@media \(max-width: 19\.98px\) \{ \.stub \{ display: none \} \}/);
    expect(icon).toMatch(/<path class="stub"[^>]*stroke="#5ac8e0"/);
    expect(icon).toMatch(/<path d="M14 12l5\.5 8\.5H26" stroke="#b7a0fb"/);
  });
});
