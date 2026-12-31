import type { MetricView, Range } from "./contracts";

/** Query keys, in their own module so the server can seed the same cache entries the hooks read. */
export const keys = {
  status: ["status"] as const,
  config: ["config"] as const,
  metrics: (view: MetricView, range: Range) => ["metrics", view, range] as const,
  requests: (params: object) => ["requests", params] as const,
  apiKeys: ["api-keys"] as const,
};
