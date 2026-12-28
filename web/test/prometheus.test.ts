// @vitest-environment node
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { QUERIES, readView, sinceUtcMidnight, toNumber } from "@/lib/server/prometheus";

const PROM = "http://prom.test";
const NOW = Date.parse("2026-12-22T10:00:00Z");
const END = NOW / 1000; // on a 30 s step already
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const vector = (result: { metric: Record<string, string>; value: [number, string] }[]) => HttpResponse.json({ status: "success", data: { resultType: "vector", result } });

describe("toNumber", () => {
  it("turns NaN and the infinities into no data", () => {
    expect(toNumber("12.5")).toBe(12.5);
    expect(toNumber("NaN")).toBeNull();
    expect(toNumber("+Inf")).toBeNull();
  });
});

describe("queries", () => {
  it("read increases without extrapolating (anchored)", () => {
    const w = { range: "1h", rate: "2m", seconds: 3600, step: 30 };
    expect(QUERIES.overview.stats?.failovers?.(w)).toBe("sum(increase(failoverlm_failovers_total[1h] anchored))");
  });

  it("split the failovers count by reason for the Overview's summary, so the reasons add up to the count", () => {
    const w = { range: "1h", rate: "2m", seconds: 3600, step: 30 };
    expect(QUERIES.overview.breakdowns?.failoverReasons?.(w)).toBe("sum by (reason) (increase(failoverlm_failovers_total[1h] anchored))");
  });

  // Found by the real budget test: 5 requests got a 402 while the attempt counter said 15 (3 targets each).
  it("count refused budget requests by outcome, apart from the skipped attempts", () => {
    const w = { range: "1h", rate: "2m", seconds: 3600, step: 30 };
    expect(QUERIES.budgets.stats?.refused?.(w)).toBe('sum(increase(failoverlm_requests_total{outcome="budget_exhausted"}[1h] anchored))');
    expect(QUERIES.budgets.stats?.denials?.(w)).toBe("sum(increase(failoverlm_budget_denials_total[1h] anchored))");
  });
});

describe("readView", () => {
  it("reads stats, breakdowns and series, and lists a failed query instead of hiding it", async () => {
    server.use(
      http.post(`${PROM}/api/v1/query`, async ({ request }) => {
        const query = new URLSearchParams(await request.text()).get("query") ?? "";
        if (query.includes("histogram_quantile")) return HttpResponse.json({ status: "error", errorType: "bad_data", error: "boom" }, { status: 400 });
        if (query.startsWith("sum by (kind, outcome, sli)")) return vector([{ metric: { kind: "chat", outcome: "ok", sli: "good" }, value: [0, "24"] }]);
        if (query.includes("failoverlm_failovers_total")) return vector([]);
        return vector([{ metric: {}, value: [0, "24"] }]);
      }),
      http.post(`${PROM}/api/v1/query_range`, () =>
        HttpResponse.json({ status: "success", data: { resultType: "matrix", result: [{ metric: { sli: "good" }, values: [[END - 30, "3"], [END, "NaN"]] }] } }),
      ),
    );
    const m = await readView(PROM, "overview", "1h", NOW);
    expect(m.stats.requests).toBe(24);
    expect(m.stats.failovers).toBeNull(); // no series: no data, and the page shows 0 for a count
    expect(m.breakdowns.outcomes).toEqual([{ labels: { kind: "chat", outcome: "ok", sli: "good" }, value: 24 }]);
    // One point per step across the whole hour; no sample is a gap (null), never a zero.
    const points = m.series.requestsBySli?.[0]?.points ?? [];
    expect(points).toHaveLength(3600 / 30 + 1);
    expect(points[0]).toEqual([END - 3600, null]);
    expect(points.slice(-2)).toEqual([
      [END - 30, 3],
      [END, null],
    ]);
    expect(m.failed.p95Ms).toContain("boom");
  });
});

describe("today's spend", () => {
  it("counts from 00:00 UTC to the current second, whatever the range", async () => {
    let seen: { query: string; time: string } | undefined;
    server.use(
      http.post(`${PROM}/api/v1/query`, async ({ request }) => {
        const params = new URLSearchParams(await request.text());
        const query = params.get("query") ?? "";
        if (query.includes("failoverlm_cost_total")) seen = { query, time: params.get("time") ?? "" };
        return vector([{ metric: {}, value: [0, query.includes("failoverlm_cost_total") ? "0.42" : "0"] }]);
      }),
      http.post(`${PROM}/api/v1/query_range`, () => HttpResponse.json({ status: "success", data: { resultType: "matrix", result: [] } })),
    );
    // 10:00:17 UTC, inside a 7-day range's hour step: the stat is read at :17, not at the step's 10:00.
    const now = Date.parse("2026-12-22T10:00:17.400Z");
    const m = await readView(PROM, "budgets", "7d", now);
    expect(m.stats.spentTodayUsd).toBe(0.42);
    expect(seen).toEqual({ query: "sum(increase(failoverlm_cost_total[36017s] anchored)) / 1e6", time: String(Math.floor(now / 1000)) });
  });

  it("never asks for an empty range just after midnight", () => {
    expect(sinceUtcMidnight(Date.parse("2026-12-22T00:00:00Z") / 1000)).toBe(1);
    expect(sinceUtcMidnight(Date.parse("2026-12-22T23:59:59Z") / 1000)).toBe(86_399);
  });
});
