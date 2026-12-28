"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "./api";
import type { MetricView, Range } from "./contracts";
import { keys } from "./query-keys";
import { modelOrder, routeOrder } from "./series";

export { keys };

/**
 * Server data, through TanStack Query. Live sources refresh on a timer that matches how often they
 * change: metrics every 30 s (the gateway exports every 10 s), source status every 15 s, the config
 * when asked. A refetch keeps the previous data on screen (no skeleton flash).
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

export function useMetrics(view: MetricView, range: Range) {
  return useQuery({
    queryKey: keys.metrics(view, range),
    queryFn: ({ signal }) => api.metrics(view, range, signal),
    refetchInterval: 30_000,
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
