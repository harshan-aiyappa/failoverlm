import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/(console)/overview-view";
import { BudgetsView } from "@/app/(console)/budgets/budgets-view";
import { ProvidersView } from "@/app/(console)/providers/providers-view";
import { RoutingView } from "@/app/(console)/routing/routing-view";
import { UsageView } from "@/app/(console)/usage/usage-view";
import type { MetricView, Metrics } from "@/lib/contracts";
import { keys } from "@/lib/query-keys";

/**
 * Layout shift (P1-13): while a page's numbers load, each chart slot holds a placeholder. When they
 * arrive and the window is empty, the "nothing in this window" box must take the same height, or the
 * page jumps on a quiet gateway. (With data, the end-to-end layout-shift test measures the real charts.)
 */
const PAGES: [MetricView, ComponentType][] = [
  ["overview", OverviewView],
  ["providers", ProvidersView],
  ["routing", RoutingView],
  ["usage", UsageView],
  ["budgets", BudgetsView],
];

const EMPTY: Metrics = { range: "1h", stepSeconds: 60, start: 0, end: 3_600, stats: {}, breakdowns: {}, series: {}, failed: {} };

function heights(view: MetricView, View: ComponentType, empty: boolean): string[] {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, { state: "not_connected", source: "config", reason: "No config file is connected." });
  if (empty) client.setQueryData(keys.metrics(view, "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-22T00:00:00Z", data: EMPTY });
  const { container, unmount } = render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <View />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  const found = [...container.querySelectorAll<HTMLElement>("[data-plot]")].map((el) => `${el.dataset.plot}:${el.style.height}`);
  unmount();
  return found;
}

describe("chart slots keep their height from loading to an empty window", () => {
  // Anything not seeded stays loading: no request ever answers.
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  for (const [view, View] of PAGES) {
    it(view, () => {
      const loading = heights(view, View, false);
      const empty = heights(view, View, true);
      expect(loading.length).toBeGreaterThan(0);
      expect(loading.every((slot) => slot.startsWith("loading:") && /^\w+:\d+px$/.test(slot))).toBe(true);
      expect(empty.every((slot) => slot.startsWith("empty:"))).toBe(true);
      expect(empty.map((slot) => slot.split(":")[1])).toEqual(loading.map((slot) => slot.split(":")[1]));
    });
  }
});
