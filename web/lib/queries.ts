"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { MetricView, Range } from "./contracts";

/**
 * Server data, through TanStack Query. Live sources refresh on a timer that matches how often they
 * change: metrics every 30 s (the gateway exports every 10 s), source status every 15 s, the config
 * when asked. A refetch keeps the previous data on screen (no skeleton flash).
 */
export const keys = {
  status: ["status"] as const,
  config: ["config"] as const,
  metrics: (view: MetricView, range: Range) => ["metrics", view, range] as const,
  requests: (params: object) => ["requests", params] as const,
  apiKeys: ["api-keys"] as const,
};

export function useStatus() {
  return useQuery({ queryKey: keys.status, queryFn: ({ signal }) => api.status(signal), refetchInterval: 15_000 });
}

export function useConfig() {
  return useQuery({ queryKey: keys.config, queryFn: ({ signal }) => api.config(signal), staleTime: 60_000 });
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
