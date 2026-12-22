import { metricViewSchema, rangeSchema, type Envelope, type Metrics } from "@/lib/contracts";
import { readEnv } from "@/lib/server/env";
import { json, ok } from "@/lib/server/http";
import { networkReason } from "@/lib/server/gateway";
import { readView } from "@/lib/server/prometheus";

export const dynamic = "force-dynamic";

const NOTE =
  "Live from Prometheus: the gateway's own counters, exported every 10 s. Spend here is the budget basis (shadow or cost), for velocity; the ledger is the money record.";

export async function GET(request: Request, context: { params: Promise<{ view: string }> }): Promise<Response> {
  const view = metricViewSchema.safeParse((await context.params).view);
  if (!view.success) return json({ error: "unknown view" }, 404);
  const range = rangeSchema.safeParse(new URL(request.url).searchParams.get("range") ?? "1h");
  if (!range.success) return json({ error: "range must be one of 15m, 1h, 6h, 24h, 7d" }, 400);

  const env = readEnv();
  let body: Envelope<Metrics>;
  if (env.FAILOVERLM_PROMETHEUS_URL === undefined) {
    body = {
      state: "not_connected",
      source: "prometheus",
      reason: "No metrics store is connected.",
      howToConnect:
        "Start the observability stack (docker compose --profile observability up -d), run the gateway with OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318, and set FAILOVERLM_PROMETHEUS_URL=http://127.0.0.1:9095.",
    };
  } else {
    try {
      const metrics = await readView(env.FAILOVERLM_PROMETHEUS_URL, view.data, range.data);
      const all = Object.keys(metrics.failed).length;
      const asked = Object.keys(metrics.stats).length + Object.keys(metrics.breakdowns).length + Object.keys(metrics.series).length;
      body =
        all > 0 && asked === 0
          ? { state: "error", source: "prometheus", message: Object.values(metrics.failed)[0] ?? "every query failed" }
          : ok("prometheus", metrics, NOTE);
    } catch (error) {
      body = { state: "error", source: "prometheus", message: networkReason(error) };
    }
  }
  return json(body);
}
