import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/(console)/overview-view";
import { MiniBars } from "@/components/console/mini-bars";
import type { Metrics } from "@/lib/contracts";
import { count } from "@/lib/format";
import { keys } from "@/lib/query-keys";

// The charts aren't under test here; ECharts can't draw in jsdom.
vi.mock("@/components/charts/echart", () => ({ EChart: () => null }));

/**
 * F-28, the bento Overview: the hero says in an icon and words whether the window is on target, how
 * the window's requests ended sits inside it, and the failover card leads with the count and the
 * reasons, read from the failovers counter split by reason. Then the fixes from its pre-ship review
 * (FAILOVERLM_E2E_QA_REPORT.md §19), named by finding.
 */

const metrics = (over: Partial<Metrics> = {}): Metrics => ({
  range: "1h",
  stepSeconds: 60,
  start: 0,
  end: 3_600,
  stats: { requests: 40, goodRatio: 0.999, failovers: 7 },
  failed: {},
  series: {},
  breakdowns: {
    outcomes: [
      { labels: { kind: "chat", outcome: "ok", sli: "good" }, value: 36 },
      { labels: { kind: "chat", outcome: "client_closed", sli: "excluded" }, value: 4 },
    ],
    failoverReasons: [
      { labels: { reason: "upstream_stalled" }, value: 2 },
      { labels: { reason: "upstream_connection_lost" }, value: 5 },
    ],
  },
  ...over,
});

function renderOverview(m?: Metrics) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, { state: "not_connected", source: "config", reason: "No config file is connected." });
  if (m) client.setQueryData(keys.metrics("overview", "1h"), { state: "ok", source: "prometheus", fetchedAt: "2026-12-28T00:00:00Z", data: m });
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <OverviewView />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

const hero = (container: HTMLElement) => {
  const el = container.querySelector<HTMLElement>("[data-slo-hero]");
  if (el === null) throw new Error("no hero");
  return el;
};

describe("the hero", () => {
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [0.999, "meets", "Meets SLO"],
    [0.9, "below", "Below SLO"],
    [null, "none", "Nothing to judge"],
  ] as const)("goodRatio %s: verdict %s, said in words beside an icon", (goodRatio, verdict, words) => {
    const { container } = renderOverview(metrics({ stats: { requests: 40, goodRatio, failovers: 7 } }));
    const el = hero(container);
    expect(el.dataset.verdict).toBe(verdict);
    const chip = el.querySelector<HTMLElement>("[data-verdict-chip]");
    expect(chip?.textContent).toBe(words);
    // The icon is decoration: the words carry the verdict for a screen reader and without colour.
    expect(chip?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("holds a placeholder chip, not a verdict, while the numbers load", () => {
    const { container } = renderOverview();
    const el = hero(container);
    expect(el.dataset.verdict).toBeUndefined();
    expect(el.querySelector("[data-verdict-chip]")).toBeNull();
    expect(within(el).getByText("Went well (SLI)")).toBeTruthy();
  });

  it("lists how the window's requests ended, largest first, each with its class, and explains the share with the counts", () => {
    const { container } = renderOverview(metrics());
    const list = within(hero(container)).getByRole("list", { name: "How requests ended in the last hour" });
    const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
    // One kind in the window: no "chat ·" on every row (UX-3).
    expect(rows).toEqual(["answered · good36", "caller left · excluded4"]);
    expect(hero(container).textContent).toContain("36 of 36 judged requests went well in the last hour, and 4 requests were excluded.");
  });

  it("names the kind when the window has more than one, never folds a rare outcome away, and words 'abandoned'", () => {
    const outcomes = [
      { labels: { kind: "chat", outcome: "ok", sli: "good" }, value: 30 },
      { labels: { kind: "prompt", outcome: "ok", sli: "good" }, value: 9 },
      ...["client_closed", "rate_limited", "unauthorized", "deadline_exceeded", "no_target_available"].map((outcome, i) => ({
        labels: { kind: "chat", outcome, sli: i < 3 ? "excluded" : "bad" },
        value: 5 - i,
      })),
      { labels: { kind: "chat", outcome: "abandoned", sli: "bad" }, value: 1 },
    ];
    const { container } = renderOverview(metrics({ breakdowns: { outcomes } }));
    const rows = within(hero(container)).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toHaveLength(8);
    expect(rows).toContain("chat · no target left · bad1");
    expect(rows).toContain("chat · gave up waiting · bad1");
    expect(rows.some((row) => row?.startsWith("Other"))).toBe(false);
  });

  it("says so when the window has no requests, and where to send one", () => {
    const { container } = renderOverview(metrics({ breakdowns: { outcomes: [], failoverReasons: [] } }));
    expect(hero(container).textContent).toContain("No requests in this window. Send one from the Failover playground.");
    expect(within(hero(container)).getByRole("link", { name: "Failover playground" }).getAttribute("href")).toBe("/playground");
  });

  it("is a heading, so heading navigation reaches it first", () => {
    const { container } = renderOverview(metrics());
    expect(within(hero(container)).getByRole("heading", { level: 3, name: "Went well (SLI)" })).toBeTruthy();
  });

  it("comes first in the grid, before the four tiles and the charts", () => {
    const { container } = renderOverview(metrics());
    const grid = hero(container).parentElement;
    expect(grid?.firstElementChild).toBe(hero(container));
    const order = [...(grid?.children ?? [])].map((cell) => cell.querySelector("h3, p")?.textContent);
    expect(order).toEqual([
      "Went well (SLI)",
      "Requests",
      "Spend",
      "Duration, p95",
      "Fallbacks",
      "Mid-answer failovers",
      "Requests a minute, by SLI class",
      "Time to first token, p95, by model",
    ]);
  });
});

describe("the failover card's summary", () => {
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  it("shows the window's count and why they happened, from the reasons breakdown", () => {
    renderOverview(metrics());
    const list = screen.getByRole("list", { name: "Mid-answer failovers by reason in the last hour" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["connection lost5", "stalled2"]);
    const summary = list.closest(".border-failover");
    // The count says what it counts to a screen reader, which reaches it after the chart's toggles.
    expect(summary?.querySelector("p")?.textContent).toBe(`Mid-answer failovers: ${count(7)}`);
    expect(within(summary as HTMLElement).getByRole("link", { name: "Failovers by route" }).getAttribute("href")).toBe("/routing");
  });

  it("says none when the window had no failovers", () => {
    renderOverview(metrics({ stats: { requests: 40, goodRatio: 0.999 }, breakdowns: { outcomes: [] } }));
    expect(screen.getByText("None in this window.")).toBeTruthy();
  });
});

// F-28's review (UX-1, A11Y-1, A11Y-2): a query that failed is never shown as zero, "none" or a verdict
// still loading; the notice above the grid names it in words.
describe("a query that failed", () => {
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  it("the share: the hero says it couldn't judge, instead of loading for ever", () => {
    const { container } = renderOverview(metrics({ stats: { requests: 40, failovers: 7 }, failed: { goodRatio: "bad_data: boom" } }));
    const el = hero(container);
    expect(el.dataset.verdict).toBe("unread");
    expect(el.querySelector("[data-verdict-chip]")?.textContent).toBe("Couldn't judge");
    expect(el.querySelector(".animate-pulse")).toBeNull();
    expect(el.textContent).toContain("—");
    expect(el.textContent).toContain("Couldn't read the share that went well");
    expect(screen.getByRole("status").textContent).toBe("1 query failed and is left out: the share that went well (bad_data: boom)");
  });

  it("the breakdowns and the count: they say they couldn't load, not that nothing happened", () => {
    const { container } = renderOverview(
      metrics({ stats: { requests: 40, goodRatio: 0.999 }, breakdowns: {}, failed: { outcomes: "timeout", failoverReasons: "timeout", failovers: "timeout" } }),
    );
    expect(hero(container).textContent).not.toContain("No requests in this window");
    // Without the outcomes the hint keeps to the target; it can't say what the share is made of.
    expect(hero(container).textContent).toContain("The SLO is 99.5% of judged requests over 30 days");
    expect(screen.getAllByText("Couldn't load: its query failed (the notice above says why).")).toHaveLength(2);
    expect(screen.queryByText("None in this window.")).toBeNull();
    expect(container.querySelector(".border-failover p")?.textContent).toBe("Mid-answer failovers: —");
  });

  it("a tile's number: a dash, not a zero", () => {
    renderOverview(metrics({ stats: { goodRatio: 0.999, failovers: 7 }, failed: { requests: "timeout" } }));
    const tile = screen.getByText("Requests", { selector: "p" }).parentElement;
    expect(tile?.textContent).toContain("—");
    expect(tile?.textContent).not.toContain("0");
  });
});

describe("MiniBars", () => {
  const bars = [
    { label: "connection lost", raw: "upstream_connection_lost", value: 50 },
    { label: "stalled", raw: "upstream_stalled", value: 25 },
    { label: "error mid-stream", raw: "upstream_error_event", value: 0.1 },
  ];
  const widths = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-mini-bar] [style]")].map((el) => el.style.width);

  it("names the list, labels each row and scales each bar to the largest, never thinner than 2%", () => {
    const { container } = render(<MiniBars bars={bars} format={String} label="Why they happened" />);
    const list = screen.getByRole("list", { name: "Why they happened" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(widths(container)).toEqual(["100%", "50%", "2%"]);
    // A label still shows its machine value on hover; the bars themselves are hidden from screen readers.
    expect(screen.getByText("connection lost").getAttribute("title")).toBe("upstream_connection_lost");
    expect(container.querySelectorAll('[data-mini-bar] > [aria-hidden="true"]')).toHaveLength(3);
  });

  it("draws no bar when every value is zero", () => {
    const { container } = render(<MiniBars bars={[{ label: "a", value: 0 }]} format={String} label="x" />);
    expect(widths(container)).toEqual(["0%"]);
  });

  it("is neutral unless a row has a colour of its own, and keeps a fill in forced colours", () => {
    const { container } = render(<MiniBars bars={bars} format={String} label="x" colorOf={(bar) => (bar.raw === "upstream_stalled" ? "var(--chart-2)" : undefined)} />);
    const fills = [...container.querySelectorAll<HTMLElement>("[data-mini-bar] [style]")];
    expect(fills.map((el) => el.style.getPropertyValue("--bar"))).toEqual(["var(--chart-neutral)", "var(--chart-2)", "var(--chart-neutral)"]);
    expect(fills[0]?.className).toContain("forced-colors:bg-[CanvasText]");
  });

  it("wraps a long label instead of cutting it off", () => {
    render(<MiniBars bars={bars} format={String} label="x" />);
    expect(screen.getByText("connection lost").className).not.toContain("truncate");
  });
});
