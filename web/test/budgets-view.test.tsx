import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BudgetsView } from "@/app/(console)/budgets/budgets-view";
import type { Metrics } from "@/lib/contracts";
import { keys } from "@/lib/query-keys";

beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
afterEach(() => vi.unstubAllGlobals());

/**
 * A refused request skips every target on its route, and each skip is one budget denial. The real budget
 * test refused 5 requests on a three-target route: the tile must say 5, and name the 15 skips apart.
 */
it("counts refused requests in the tile, and the skipped attempts apart", () => {
  const metrics: Metrics = { range: "1h", stepSeconds: 60, start: 0, end: 3_600, stats: { refused: 5, denials: 15 }, breakdowns: {}, series: {}, failed: {} };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, { state: "not_connected", source: "config", reason: "No config file is connected." });
  client.setQueryData(keys.metrics("budgets", "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-23T00:00:00Z", data: metrics });
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <BudgetsView />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  const tile = screen.getByText("Requests refused").parentElement as HTMLElement;
  // The value comes straight after the label, and the hint names the skipped attempts.
  expect(tile.textContent).toMatch(/^Requests refused5over a cap, the last hour · 15 attempts skipped$/);
});
