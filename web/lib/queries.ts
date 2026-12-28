"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "./api";
import { RANGE_STEP_SECONDS, type MetricView, type Range } from "./contracts";
import { keys } from "./query-keys";
import { modelOrder, routeOrder } from "./series";

export { keys };

/**
 * Server data, through TanStack Query. Live sources refresh on a timer that matches how often they
 * change: metrics at most every 30 s and no sooner than their range's next step (metricsPollMs), source
 * status every 15 s, the config when asked. A refetch keeps the previous data on screen (no skeleton flash).
 */
export function useStatus() {
  return useQuery({ queryKey: keys.status, queryFn: ({ signal }) => api.status(signal), refetchInterval: 15_000 });
}

export function useConfig() {
  return useQuery({ queryKey: keys.config, queryFn: ({ signal }) => api.config(signal), staleTime: 60_000 });
}

/**
 * The charts' colour orders, from the config: models in the order the routes try them, routes in config
 * order. Undefined until the config is read (a chart then orders its own keys).
 */
export function useColorOrder(): { models?: string[]; routes?: string[] } {
  const config = useConfig();
  const routes = config.data?.state === "ok" ? config.data.data.routes : undefined;
  return useMemo(() => (routes === undefined ? {} : { models: modelOrder(routes), routes: routeOrder(routes) }), [routes]);
}

const POLL_FLOOR_MS = 30_000;
/** Prometheus may not have the boundary's last export yet; asking a moment later gets it. */
const AFTER_BOUNDARY_MS = 2_000;

/**
 * When a view next asks again. The server rounds a window's end down to a whole step (24h: 10 min,
 * 7d: 1 h), so asking every 30 s returned the same answer 19 times in 20 (24h) or 119 in 120 (7d).
 * Wait until just after the next boundary instead, never less than 30 s. Budgets stay at 30 s: their
 * "spent today" tile runs to now, not to a step.
 */
export function metricsPollMs(view: MetricView, range: Range, now = Date.now()): number {
  const step = RANGE_STEP_SECONDS[range] * 1000;
  if (view === "budgets" || step <= POLL_FLOOR_MS) return POLL_FLOOR_MS;
  return Math.max(POLL_FLOOR_MS, step - (now % step) + AFTER_BOUNDARY_MS);
}

export function useMetrics(view: MetricView, range: Range) {
  return useQuery({
    queryKey: keys.metrics(view, range),
    queryFn: ({ signal }) => api.metrics(view, range, signal),
    // A function: TanStack works it out again after every fetch, so each wait ends at the next boundary.
    refetchInterval: () => metricsPollMs(view, range),
    // Fresh until the next step can change it, so going back to the tab doesn't refetch the same answer.
    staleTime: view === "budgets" ? POLL_FLOOR_MS : Math.max(POLL_FLOOR_MS, RANGE_STEP_SECONDS[range] * 1000),
    placeholderData: keepPreviousData,
  });
}

export function useRequests(params: { q: string; route: string | null; outcome: string | null; page: number; pageSize: number }) {
  return useQuery({
    queryKey: keys.requests(params),
    queryFn: ({ signal }) => api.requests(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function useApiKeys() {
  return useQuery({ queryKey: keys.apiKeys, queryFn: ({ signal }) => api.keys(signal) });
}
