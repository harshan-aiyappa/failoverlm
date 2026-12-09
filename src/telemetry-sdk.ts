/**
 * Turns the gateway's telemetry on (S7, ADR 0007): registers OpenTelemetry's
 * SDK so the API calls in src/telemetry.ts record something, and sends what
 * they record over OTLP/HTTP. Only scripts call this; the gateway's own code
 * depends on the API alone.
 *
 * On when OTEL_EXPORTER_OTLP_ENDPOINT is set (e.g. http://127.0.0.1:4318 for
 * `docker compose --profile observability up -d`). The exporters read the
 * standard OTEL_* variables themselves (endpoint, headers, timeouts), and
 * OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES (e.g. service.instance.id=…)
 * are added to every span and metric.
 *
 * - Every trace is kept by default (OTEL_TRACES_SAMPLER_ARG sets a ratio).
 *   At real traffic the right place to choose is a collector that sees whole
 *   traces (tail sampling: keep every error and slow request, a share of the
 *   rest); the ratio here is the crude head-sampled fallback.
 * - An incoming traceparent header is not trusted: a caller could force every
 *   request to be sampled. Each request starts its own trace.
 * - Spans are batched and sent off the request path; a collector that's down
 *   costs dropped spans, never a slower request. Export errors are logged.
 */
import { DiagLogLevel, diag, metrics, trace } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { detectResources, envDetector, resourceFromAttributes } from "@opentelemetry/resources";
import { AggregationType, MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider } from "@opentelemetry/sdk-trace";
import type { Logger } from "./log.ts";

export const OTLP_ENDPOINT_ENV = "OTEL_EXPORTER_OTLP_ENDPOINT";

/** Time buckets for model calls, in ms: local models take seconds, so the defaults (up to 10 s) are too fine at the bottom and too short at the top. */
const MS_BUCKETS = [50, 100, 250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 120_000];
/** Gaps between tokens: tens of ms normally; the limit that cuts a stalled stream is 8 s by default. */
const GAP_BUCKETS = [5, 10, 20, 50, 100, 250, 500, 1_000, 2_000, 4_000, 8_000];

export interface Telemetry {
  /** Sends whatever is still buffered, then stops. */
  shutdown(): Promise<void>;
}

export interface TelemetryOptions {
  env: Readonly<Record<string, string | undefined>>;
  log: Logger;
  /** service.version on every span and metric. */
  version: string;
  /** How often metrics are sent. Default 10 s. */
  metricIntervalMs?: number;
}

/** Registers the SDK if OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise does nothing and returns undefined. */
export function startTelemetry({ env, log, version, metricIntervalMs = 10_000 }: TelemetryOptions): Telemetry | undefined {
  if (env[OTLP_ENDPOINT_ENV] === undefined || env[OTLP_ENDPOINT_ENV] === "") return undefined;

  // Export failures reach the log, briefly: the message, never the payload.
  const report = (level: string) => (message: string) => log("telemetry_problem", { level, message: String(message).slice(0, 200) });
  diag.setLogger({ error: report("error"), warn: report("warn"), info: () => {}, debug: () => {}, verbose: () => {} }, DiagLogLevel.WARN);

  // The environment's attributes (OTEL_RESOURCE_ATTRIBUTES, OTEL_SERVICE_NAME) win over the defaults.
  const resource = resourceFromAttributes({ "service.name": "failoverlm", "service.version": version }).merge(detectResources({ detectors: [envDetector] }));
  const ratio = Number(env.OTEL_TRACES_SAMPLER_ARG ?? "1");
  const tracerProvider = new TracerProvider({
    resource,
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 1) }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: metricIntervalMs })],
    views: [
      ...["failoverlm.time_to_first_token", "failoverlm.request.duration"].map((instrumentName) => ({
        instrumentName,
        aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM as const, options: { boundaries: MS_BUCKETS } },
      })),
      { instrumentName: "failoverlm.token_gap", aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM as const, options: { boundaries: GAP_BUCKETS } } },
    ],
  });
  trace.setGlobalTracerProvider(tracerProvider);
  metrics.setGlobalMeterProvider(meterProvider);

  return {
    async shutdown() {
      await Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()]);
    },
  };
}
