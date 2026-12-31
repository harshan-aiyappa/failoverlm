import "server-only";
import { z } from "zod";
import { RANGE_STEP_SECONDS, type Breakdown, type MetricView, type Metrics, type Range, type Series, type SourceStatus } from "@/lib/contracts";
import { hostOf } from "./env";
import { fetchWithin } from "./http";
import { networkReason } from "./gateway";

/**
 * Reads the gateway's metrics from Prometheus's HTTP API, the same store the shipped Grafana
 * dashboard reads (observability/dashboards/failoverlm.json). The queries are that dashboard's,
 * with its $__range and $__rate_interval written out per range. Nothing here is user input: the
 * range comes from a fixed list, so no text from the browser reaches a query.
 */

interface Window {
  /** The whole window, for totals: increase(...[R]). */
  range: string;
  seconds: number;
  /** Rate window for series points: at least four 10 s metric exports. */
  rate: string;
  step: number;
}

export const WINDOWS: Record<Range, Window> = {
  "15m": { range: "15m", seconds: 900, rate: "1m", step: RANGE_STEP_SECONDS["15m"] },
  "1h": { range: "1h", seconds: 3_600, rate: "2m", step: RANGE_STEP_SECONDS["1h"] },
  "6h": { range: "6h", seconds: 21_600, rate: "10m", step: RANGE_STEP_SECONDS["6h"] },
  "24h": { range: "24h", seconds: 86_400, rate: "30m", step: RANGE_STEP_SECONDS["24h"] },
  "7d": { range: "7d", seconds: 604_800, rate: "2h", step: RANGE_STEP_SECONDS["7d"] },
};

/**
 * `anchored` (Prometheus 3) reads a counter's increase from the samples in the window without
 * extrapolating, as the dashboard does: a short test run otherwise reads as 1.3 failovers.
 */
const A = " anchored";

type QuerySet = {
  stats?: Record<string, (w: Window) => string>;
  /**
   * Stats for the UTC day so far, whatever the range: budgets reset at 00:00 UTC, so a rolling
   * window can't say how close a cap is. Given the seconds since midnight UTC; read at the current second.
   */
  today?: Record<string, (sinceMidnight: number) => string>;
  breakdowns?: Record<string, (w: Window) => string>;
  series?: Record<string, (w: Window) => string>;
};

const total = (metric: string, by?: string, filter = "") => (w: Window) =>
  by === undefined
    ? `sum(increase(${metric}${filter}[${w.range}]${A}))`
    : `sum by (${by}) (increase(${metric}${filter}[${w.range}]${A}))`;

export const QUERIES: Record<MetricView, QuerySet> = {
  overview: {
    stats: {
      requests: total("failoverlm_requests_total"),
      goodRatio: (w) =>
        `${total("failoverlm_requests_total", undefined, '{sli="good"}')(w)} / ${total("failoverlm_requests_total", undefined, '{sli=~"good|bad"}')(w)}`,
      failovers: total("failoverlm_failovers_total"),
      fallbacks: total("failoverlm_fallbacks_total"),
      spendUsd: (w) => `${total("failoverlm_cost_total")(w)} / 1e6`,
      p95Ms: (w) => `histogram_quantile(0.95, sum by (le) (rate(failoverlm_request_duration_milliseconds_bucket[${w.range}])))`,
    },
    breakdowns: {
      outcomes: total("failoverlm_requests_total", "kind, outcome, sli"),
      // The same counter as the failovers tile, split by why the answering model stopped.
      failoverReasons: total("failoverlm_failovers_total", "reason"),
    },
    series: {
      requestsBySli: (w) => `sum by (sli) (rate(failoverlm_requests_total[${w.rate}])) * 60`,
      failoversByReason: (w) => `sum by (reason) (rate(failoverlm_failovers_total[${w.rate}])) * 60`,
      ttftP95ByModel: (w) =>
        `histogram_quantile(0.95, sum by (le, model) (rate(failoverlm_time_to_first_token_milliseconds_bucket[${w.rate}])))`,
    },
  },
  providers: {
    breakdowns: {
      attempts: total("failoverlm_attempts_total", "provider, model, result"),
      ttftP95: (w) =>
        `histogram_quantile(0.95, sum by (le, provider, model) (rate(failoverlm_time_to_first_token_milliseconds_bucket[${w.range}])))`,
      breaker: total("failoverlm_breaker_transitions_total", "provider, model, from, to"),
    },
    series: {
      failureRateByModel: (w) =>
        `(sum by (model) (rate(failoverlm_attempts_total{result!~"ok|client_closed|skipped_.*"}[${w.rate}])) or 0 * sum by (model) (rate(failoverlm_attempts_total{result!~"skipped_.*"}[${w.rate}]))) / sum by (model) (rate(failoverlm_attempts_total{result!~"skipped_.*"}[${w.rate}]))`,
    },
  },
  routing: {
    breakdowns: {
      failovers: total("failoverlm_failovers_total", "route, reason, method"),
      fallbacks: total("failoverlm_fallbacks_total", "route"),
      requests: total("failoverlm_requests_total", "route, sli"),
    },
    series: {
      failoversByRoute: (w) => `sum by (route) (rate(failoverlm_failovers_total[${w.rate}])) * 60`,
    },
  },
  usage: {
    stats: {
      spendUsd: (w) => `${total("failoverlm_cost_total")(w)} / 1e6`,
      inputTokens: total("failoverlm_tokens_total", undefined, '{gen_ai_token_type="input"}'),
      outputTokens: total("failoverlm_tokens_total", undefined, '{gen_ai_token_type="output"}'),
    },
    breakdowns: {
      tokensByModel: total("failoverlm_tokens_total", "model, gen_ai_token_type"),
      spendByModel: (w) => `${total("failoverlm_cost_total", "provider, model, basis")(w)} / 1e6`,
      spendByRoute: (w) => `${total("failoverlm_cost_total", "route")(w)} / 1e6`,
    },
    series: {
      spendPerHourByModel: (w) => `sum by (model) (rate(failoverlm_cost_total[${w.rate}])) * 3600 / 1e6`,
      tokensPerMinute: (w) => `sum by (gen_ai_token_type) (rate(failoverlm_tokens_total[${w.rate}])) * 60`,
    },
  },
  budgets: {
    stats: {
      // Requests the gateway answered with 402. A refused request skips every target on its route, and
      // each skip is one budget denial (an attempt), so the two counts differ by the route's length.
      refused: total("failoverlm_requests_total", undefined, '{outcome="budget_exhausted"}'),
      denials: total("failoverlm_budget_denials_total"),
    },
    today: {
      // Settled spend for every tenant together, on the budget basis (the counter's own basis). Below the
      // smallest cap, no tenant or feature can be over its cap; per-tenant balance needs the gateway.
      spentTodayUsd: (seconds) => `sum(increase(failoverlm_cost_total[${seconds}s]${A})) / 1e6`,
    },
    breakdowns: {
      denials: total("failoverlm_budget_denials_total", "route, scope"),
    },
    series: {
      denialsPerMinute: (w) => `sum by (scope) (rate(failoverlm_budget_denials_total[${w.rate}])) * 60`,
    },
  },
};

// ---------- the HTTP API ----------

const sample = z.tuple([z.number(), z.string()]);
const apiResponse = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("success"),
    data: z.discriminatedUnion("resultType", [
      z.object({ resultType: z.literal("vector"), result: z.array(z.object({ metric: z.record(z.string(), z.string()), value: sample })) }),
      z.object({ resultType: z.literal("matrix"), result: z.array(z.object({ metric: z.record(z.string(), z.string()), values: z.array(sample) })) }),
      z.object({ resultType: z.literal("scalar"), result: sample }),
    ]),
  }),
  z.object({ status: z.literal("error"), errorType: z.string().optional(), error: z.string() }),
]);
type ApiData = Extract<z.infer<typeof apiResponse>, { status: "success" }>["data"];

export class PromError extends Error {}

/** "NaN" and the infinities (an empty histogram, a ratio of zeros) become null: no data, not a number. */
export function toNumber(text: string): number | null {
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

async function call(baseUrl: string, path: string, params: Record<string, string>): Promise<ApiData> {
  const response = await fetchWithin(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    timeoutMs: 8_000,
  });
  const body = apiResponse.safeParse(await response.json().catch(() => null));
  if (!body.success) throw new PromError(`Prometheus answered ${response.status} with an unexpected body`);
  if (body.data.status === "error") throw new PromError(body.data.error);
  return body.data.data;
}

export async function instant(baseUrl: string, query: string, time: number): Promise<Breakdown> {
  const data = await call(baseUrl, "/api/v1/query", { query, time: String(time) });
  if (data.resultType === "scalar") return [{ labels: {}, value: toNumber(data.result[1]) ?? 0 }];
  if (data.resultType !== "vector") throw new PromError(`expected a vector, got a ${data.resultType}`);
  return data.result.flatMap((item) => {
    const value = toNumber(item.value[1]);
    return value === null ? [] : [{ labels: withoutName(item.metric), value }];
  });
}

export async function range(baseUrl: string, query: string, start: number, end: number, step: number): Promise<Series> {
  const data = await call(baseUrl, "/api/v1/query_range", { query, start: String(start), end: String(end), step: String(step) });
  if (data.resultType !== "matrix") throw new PromError(`expected a matrix, got a ${data.resultType}`);
  return data.result.map((item) => {
    const byTime = new Map(item.values.map(([t, v]) => [t, toNumber(v)]));
    const points: [number, number | null][] = [];
    for (let t = start; t <= end; t += step) points.push([t, byTime.get(t) ?? null]);
    return { labels: withoutName(item.metric), points };
  });
}

function withoutName(metric: Record<string, string>): Record<string, string> {
  const { __name__: _name, ...rest } = metric;
  void _name;
  return rest;
}

/** Seconds from 00:00 UTC to `nowSeconds`, at least 1 (a range of 0 s isn't a query). */
export function sinceUtcMidnight(nowSeconds: number): number {
  return Math.max(1, Math.floor(nowSeconds) % 86_400);
}

/** Runs one view's queries in parallel. A failed query is reported by name; the others still show. */
export async function readView(baseUrl: string, view: MetricView, rangeName: Range, now = Date.now()): Promise<Metrics> {
  const w = WINDOWS[rangeName];
  const end = Math.floor(now / 1000 / w.step) * w.step;
  const start = end - w.seconds;
  const nowSeconds = Math.floor(now / 1000);
  const set = QUERIES[view];
  const failed: Record<string, string> = {};
  const stats: Record<string, number | null> = {};
  const breakdowns: Record<string, Breakdown> = {};
  const series: Record<string, Series> = {};
  const note = (name: string) => (error: unknown) => {
    failed[name] = error instanceof PromError ? error.message : networkReason(error);
  };
  await Promise.all([
    ...Object.entries(set.stats ?? {}).map(([name, q]) =>
      instant(baseUrl, q(w), end).then((rows) => {
        stats[name] = rows.length === 0 ? null : rows.reduce((sum, row) => sum + row.value, 0);
      }, note(name)),
    ),
    ...Object.entries(set.today ?? {}).map(([name, q]) =>
      instant(baseUrl, q(sinceUtcMidnight(nowSeconds)), nowSeconds).then((rows) => {
        stats[name] = rows.length === 0 ? null : rows.reduce((sum, row) => sum + row.value, 0);
      }, note(name)),
    ),
    ...Object.entries(set.breakdowns ?? {}).map(([name, q]) =>
      instant(baseUrl, q(w), end).then((rows) => {
        breakdowns[name] = rows;
      }, note(name)),
    ),
    ...Object.entries(set.series ?? {}).map(([name, q]) =>
      range(baseUrl, q(w), start, end, w.step).then((rows) => {
        series[name] = rows;
      }, note(name)),
    ),
  ]);
  return { range: rangeName, stepSeconds: w.step, start, end, stats, breakdowns, series, failed };
}

/** Is Prometheus answering? GET /-/ready, as its own health check. */
export async function prometheusStatus(baseUrl: string | undefined): Promise<SourceStatus> {
  if (baseUrl === undefined) {
    return { configured: false, reachable: false, target: null, latencyMs: null, detail: "FAILOVERLM_PROMETHEUS_URL is not set" };
  }
  const started = performance.now();
  try {
    const response = await fetchWithin(`${baseUrl}/-/ready`, { timeoutMs: 2_000 });
    return {
      configured: true,
      reachable: response.ok,
      target: hostOf(baseUrl),
      latencyMs: Math.round(performance.now() - started),
      detail: response.ok ? "ready" : `GET /-/ready answered ${response.status}`,
    };
  } catch (error) {
    return { configured: true, reachable: false, target: hostOf(baseUrl), latencyMs: null, detail: networkReason(error) };
  }
}
