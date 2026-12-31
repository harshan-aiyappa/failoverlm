import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/(console)/overview-view";
import { ProvidersView } from "@/app/(console)/providers/providers-view";
import { UsageView } from "@/app/(console)/usage/usage-view";
import type { ConfigView, MetricView, Metrics } from "@/lib/contracts";
import { metricsPollMs } from "@/lib/queries";
import { keys } from "@/lib/query-keys";

// Every EChart render, by its accessible name, with the build it was given.
const renders: { label: string; build: unknown }[] = [];
vi.mock("@/components/charts/echart", () => ({
  EChart: ({ build, label }: { build: unknown; label: string }) => {
    renders.push({ label, build });
    return null;
  },
}));

// a11y-20: the server rounds a window's end down to a whole step, so polling sooner than that repeats the answer.
describe("metricsPollMs", () => {
  const at = (seconds: number) => seconds * 1000;
  it("keeps 30 s where the step is 30 s or less", () => {
    expect(metricsPollMs("overview", "15m", at(1_000_007))).toBe(30_000);
    expect(metricsPollMs("overview", "1h", at(1_000_007))).toBe(30_000);
  });

  it("waits until just after the next step for the longer ranges", () => {
    expect(metricsPollMs("overview", "6h", at(180 * 1000 + 2))).toBe(180_000);
    expect(metricsPollMs("usage", "24h", at(600 * 1000))).toBe(602_000);
    expect(metricsPollMs("routing", "7d", at(3_600 * 1000 + 1_800))).toBe(1_802_000);
  });

  it("never asks sooner than 30 s, even just before a boundary", () => {
    expect(metricsPollMs("overview", "24h", at(600 * 1000 - 5))).toBe(30_000);
  });

  it("keeps Budgets at 30 s: spent today runs to now, not to a step", () => {
    expect(metricsPollMs("budgets", "7d", at(3_600 * 1000))).toBe(30_000);
  });
});

const CONFIG: ConfigView = {
  file: "gateway.json",
  modifiedAt: "2026-12-28T00:00:00Z",
  gatewayListen: null,
  providers: [],
  routes: [{ name: "relay", localOnly: true, maxOutputTokens: 512, deadlineMs: 30_000, personalData: "allowed", onRefusal: "stop", targets: [{ provider: "fake", model: "primary", continuation: "prefill" }], tiers: null }],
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
const METRICS: Metrics = {
  range: "1h",
  stepSeconds: 30,
  start: 0,
  end: 3_600,
  stats: { requests: 18 },
  failed: {},
  series: {
    requestsBySli: by("sli", ["good", "bad"]),
    failoversByReason: by("reason", ["upstream_stalled"]),
    ttftP95ByModel: by("model", ["primary"]),
    failureRateByModel: by("model", ["primary"]),
    spendPerHourByModel: by("model", ["primary"]),
    tokensPerMinute: by("gen_ai_token_type", ["input", "output"]),
  },
  breakdowns: {
    outcomes: [{ labels: { kind: "chat", outcome: "ok" }, value: 4 }],
    attempts: [{ labels: { model: "primary", result: "ok" }, value: 4 }],
    ttftP95: [{ labels: { provider: "fake", model: "primary" }, value: 120 }],
    spendByModel: [{ labels: { provider: "fake", model: "primary" }, value: 0.2 }],
    spendByRoute: [{ labels: { route: "relay" }, value: 0.2 }],
    tokensByModel: [{ labels: { model: "primary", gen_ai_token_type: "output" }, value: 30 }],
  },
};

// A poll that changed nothing still re-renders the page (its fetch time is new). TanStack keeps the
// unchanged data as the same object, so each chart must get the same build and skip its redraw.
describe.each<[string, MetricView, ComponentType]>([
  ["Overview", "overview", OverviewView],
  ["Providers", "providers", ProvidersView],
  ["Usage", "usage", UsageView],
])("%s after a poll that changed nothing", (_, view, View) => {
  it("hands every chart the same build", async () => {
    renders.length = 0;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(keys.config, { state: "ok", source: "config", fetchedAt: "2026-12-28T00:00:00Z", data: CONFIG });
    client.setQueryData(keys.metrics(view, "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-28T00:00:00Z", data: METRICS });
    render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={client}>
          <View />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
    const first = new Map(renders.map((r) => [r.label, r.build]));
    expect(first.size).toBeGreaterThanOrEqual(3);
    renders.length = 0;
    act(() => {
      client.setQueryData(keys.metrics(view, "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-28T00:00:30Z", data: structuredClone(METRICS) });
    });
    // TanStack tells observers on the next task, so wait for the re-render.
    await waitFor(() => expect(renders.length).toBeGreaterThan(0));
    for (const { label, build } of renders) expect(build, label.split(":")[0]).toBe(first.get(label));
  });
});
