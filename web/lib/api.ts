import { z } from "zod";
import {
  configViewSchema,
  envelope,
  keyRowSchema,
  metricsSchema,
  requestPageSchema,
  statusSchema,
  type ConfigView,
  type Envelope,
  type KeyRow,
  type MetricView,
  type Metrics,
  type Range,
  type RequestPage,
  type Status,
} from "./contracts";

/** The browser's side of the console's own API (app/api/*). Every answer is checked against its contract. */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function get<T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
  const response = await fetch(path, { signal, headers: { accept: "application/json" } });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${response.status}`;
    throw new ApiError(message, response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(`unexpected answer from ${path}`, response.status);
  return parsed.data;
}

const configEnvelope = envelope(configViewSchema);
const metricsEnvelope = envelope(metricsSchema);
const requestsEnvelope = envelope(requestPageSchema);
const keysEnvelope = envelope(z.array(keyRowSchema));

export const api = {
  status: (signal?: AbortSignal): Promise<Status> => get("/api/status", statusSchema, signal),
  config: (signal?: AbortSignal) => get("/api/config", configEnvelope, signal) as Promise<Envelope<ConfigView>>,
  metrics: (view: MetricView, range: Range, signal?: AbortSignal) =>
    get(`/api/metrics/${view}?range=${range}`, metricsEnvelope, signal) as Promise<Envelope<Metrics>>,
  requests: (params: { q: string; route: string | null; outcome: string | null; page: number; pageSize: number }, signal?: AbortSignal) => {
    const search = new URLSearchParams({ q: params.q, page: String(params.page), pageSize: String(params.pageSize) });
    if (params.route) search.set("route", params.route);
    if (params.outcome) search.set("outcome", params.outcome);
    return get(`/api/requests?${search}`, requestsEnvelope, signal) as Promise<Envelope<RequestPage>>;
  },
  keys: (signal?: AbortSignal) => get("/api/keys", keysEnvelope, signal) as Promise<Envelope<KeyRow[]>>,
};
