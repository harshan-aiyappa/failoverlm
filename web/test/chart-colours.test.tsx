import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { EChartsCoreOption } from "echarts/core";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/(console)/overview-view";
import { ProvidersView } from "@/app/(console)/providers/providers-view";
import { RoutingView } from "@/app/(console)/routing/routing-view";
import { UsageView } from "@/app/(console)/usage/usage-view";
import type { ChartTheme } from "@/components/charts/theme";
import type { ConfigView, MetricView, Metrics, RouteView } from "@/lib/contracts";
import { keys } from "@/lib/query-keys";

// Every chart a page draws, by its accessible name, with the option it builds.
type Build = (theme: ChartTheme, width: number) => EChartsCoreOption;
const charts: { label: string; build: Build }[] = [];
vi.mock("@/components/charts/echart", () => ({
  EChart: ({ build, label }: { build: Build; label: string }) => {
    charts.push({ label, build });
    return null;
  },
}));

/**
 * visual-9 on whole pages: with the config read, each page gives a model (or route) one colour across
 * all its charts, in route order, and never gives that colour to something else on the same page.
 */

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
  targets: models.map((model) => ({ provider: "fake", model, continuation: "prefill" })),
  tiers: null,
});
const CONFIG: ConfigView = {
  file: "gateway.json",
  modifiedAt: "2026-12-28T00:00:00Z",
  gatewayListen: null,
  providers: [],
  // Not alphabetical, so a colour that follows config order can't pass by sorting names.
  routes: [route("relay-instruction", ["primary", "backup"]), route("relay", ["primary", "backup", "last-resort"])],
  prices: [],
  money: null,
  auth: null,
  prompts: [],
};

const points: [number, number | null][] = [
  [0, 1],
  [60, 2],
];
const by = (label: string, values: string[]) => values.map((value) => ({ labels: { [label]: value }, points }));
const rows = (values: Record<string, string>[]) => values.map((labels, i) => ({ labels, value: 10 - i }));
// Alphabetical order (backup before primary) is what the old charts coloured by.
const METRICS: Metrics = {
  range: "1h",
  stepSeconds: 60,
  start: 0,
  end: 3_600,
  stats: { requests: 18 },
  failed: {},
  series: {
    requestsBySli: by("sli", ["excluded", "good"]),
    failoversByReason: by("reason", ["upstream_connection_lost", "upstream_stalled"]),
    ttftP95ByModel: by("model", ["backup", "primary"]),
    failureRateByModel: by("model", ["backup", "primary"]),
    spendPerHourByModel: by("model", ["backup", "primary"]),
    tokensPerMinute: by("gen_ai_token_type", ["input", "output"]),
    failoversByRoute: by("route", ["relay", "relay-instruction"]),
  },
  breakdowns: {
    outcomes: rows([{ kind: "chat", outcome: "ok" }]),
    failoverReasons: rows([{ reason: "upstream_stalled" }, { reason: "upstream_connection_lost" }]),
    ttftP95: rows([
      { provider: "fake", model: "backup" },
      { provider: "fake", model: "primary" },
    ]),
    attempts: rows([
      { model: "primary", result: "ok" },
      { model: "backup", result: "ok" },
    ]),
    spendByModel: rows([
      { provider: "fake", model: "primary" },
      { provider: "fake", model: "backup" },
    ]),
    spendByRoute: rows([{ route: "relay" }, { route: "relay-instruction" }]),
    tokensByModel: rows([
      { model: "primary", gen_ai_token_type: "output" },
      { model: "backup", gen_ai_token_type: "output" },
    ]),
  },
};

type Option = { series: { type: string; name?: string; color?: string; data: unknown[] }[]; yAxis: { data?: string[] } };

/** name → colour for a line chart; label → colour for a bar chart. */
function colours(labelStart: string): Record<string, string> {
  const chart = charts.find((c) => c.label.startsWith(labelStart));
  if (chart === undefined) throw new Error(`no chart named "${labelStart}…" among ${charts.map((c) => c.label.split(":")[0]).join(", ")}`);
  const option = chart.build(theme, 900) as unknown as Option;
  const first = option.series[0];
  if (first?.type === "bar") {
    return Object.fromEntries((option.yAxis.data ?? []).map((label, i) => [label, (first.data[i] as { itemStyle: { color: string } }).itemStyle.color]));
  }
  return Object.fromEntries(option.series.filter((s) => s.type === "line").map((s) => [s.name ?? "", s.color ?? ""]));
}

function renderPage(view: MetricView, View: ComponentType) {
  charts.length = 0;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, { state: "ok", source: "config", fetchedAt: "2026-12-28T00:00:00Z", data: CONFIG });
  client.setQueryData(keys.metrics(view, "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-28T00:00:00Z", data: METRICS });
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <View />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

describe("visual-9: one colour per model or route across a page", () => {
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  it("Providers: primary and backup keep their route-order colours in the line and in both bar charts", () => {
    renderPage("providers", ProvidersView);
    expect(colours("Attempt failure rate by model")).toEqual({ primary: "#s1", backup: "#s2" });
    expect(colours("Time to first token p95 by provider and model")).toEqual({ "fake · backup": "#s2", "fake · primary": "#s1" });
    expect(colours("Attempts by model and result")).toEqual({ "primary · answered": "#s1", "backup · answered": "#s2" });
  });

  it("Usage: input and output don't take a model's colour, and route bars stay neutral", () => {
    renderPage("usage", UsageView);
    const models = colours("Spend an hour by model");
    const tokens = colours("Tokens a minute");
    expect(models).toEqual({ primary: "#s1", backup: "#s2" });
    expect(Object.values(tokens).filter((c) => Object.values(models).includes(c))).toEqual([]);
    expect(colours("Spend by provider and model")).toEqual({ "fake · primary": "#s1", "fake · backup": "#s2" });
    expect(colours("Tokens by model and type")).toEqual({ "primary · output": "#s1", "backup · output": "#s2" });
    expect(new Set(Object.values(colours("Spend by route")))).toEqual(new Set(["#neutral"]));
  });

  it("Overview: reasons don't take a model's colour, excluded requests and outcome bars are neutral", () => {
    const { container } = renderPage("overview", OverviewView);
    const models = colours("Time to first token p95 by model");
    const reasons = colours("Mid-answer failovers a minute by reason");
    expect(models).toEqual({ primary: "#s1", backup: "#s2" });
    expect(Object.values(reasons).filter((c) => Object.values(models).includes(c))).toEqual([]);
    expect(colours("Requests a minute by SLI class")).toEqual({ good: "#good", excluded: "#neutral" });
    // How requests ended is no longer a chart (F-28): its rows in the hero take the neutral, never a model's colour.
    expect(charts.some((c) => c.label.startsWith("Requests by outcome"))).toBe(false);
    const outcomeBars = container.querySelectorAll<HTMLElement>('[aria-label^="How requests ended"] [data-mini-bar] [style]');
    expect(outcomeBars).toHaveLength(1);
    expect(outcomeBars[0]?.style.getPropertyValue("--bar")).toBe("var(--chart-neutral)");
    // Second review (VIS2-5): reasons are failovers, so the lines are all the failover violet, told apart by their
    // stroke (as Routing draws them violet), and the bars beside the chart are violet too: never a model's colour.
    expect(new Set(Object.values(reasons))).toEqual(new Set(["#failover"]));
    const option = charts.find((c) => c.label.startsWith("Mid-answer failovers a minute by reason"))!.build(theme, 900) as unknown as Option;
    const strokes = option.series.filter((s) => s.type === "line").map((s) => JSON.stringify((s as { lineStyle?: { type?: unknown } }).lineStyle?.type));
    expect(new Set(strokes).size).toBe(strokes.length);
    const reasonBars = [...container.querySelectorAll<HTMLElement>('[aria-label^="Mid-answer failovers by reason"] [data-mini-bar] [style]')].map((bar) => bar.style.getPropertyValue("--bar"));
    expect(reasonBars.length).toBeGreaterThan(0);
    expect(new Set(reasonBars)).toEqual(new Set(["var(--failover)"]));
  });

  it("Routing: routes take their colours in config order", () => {
    renderPage("routing", RoutingView);
    expect(colours("Mid-answer failovers a minute by route")).toEqual({ "relay-instruction": "#s1", relay: "#s2" });
  });
});
