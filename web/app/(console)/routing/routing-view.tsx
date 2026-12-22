"use client";
import { Bars, barsHeight } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { RouteChain } from "@/components/console/route-chain";
import type { Breakdown, Metrics, RouteView } from "@/lib/contracts";
import { FAILOVER_HINT, FALLBACK_HINT } from "@/lib/counters";
import { count, ms, percent } from "@/lib/format";
import { useConfig, useMetrics } from "@/lib/queries";
import { hasPoints, toBars, toLines } from "@/lib/series";

const perMinute = (v: number) => `${v < 10 ? v.toFixed(2) : Math.round(v)}/min`;

/** Good ÷ (good + bad) for one route, from requests by route and SLI class. */
export function routeGoodRatio(route: string, requests: Breakdown | undefined): number | null {
  const rows = (requests ?? []).filter((row) => row.labels.route === route);
  const good = rows.filter((row) => row.labels.sli === "good").reduce((sum, row) => sum + row.value, 0);
  const bad = rows.filter((row) => row.labels.sli === "bad").reduce((sum, row) => sum + row.value, 0);
  return good + bad === 0 ? null : good / (good + bad);
}

export function RoutingView() {
  const [range] = useRange();
  const config = useConfig();
  const metrics = useMetrics("routing", range);
  const m = metrics.data?.state === "ok" ? metrics.data.data : undefined;
  return (
    <>
      <PageHeader
        title="Routing and failover"
        lead="A caller names a route as its model. The gateway tries the route's targets in order; when one breaks part way through an answer, the next carries on from where it stopped."
        actions={<RangePicker />}
      />
      <DataState query={config}>
        {(c) => (
          <div className="space-y-4">
            {c.routes.map((route) => (
              <RouteCard key={route.name} route={route} metrics={m} />
            ))}
          </div>
        )}
      </DataState>
      <section aria-label="Failovers in the window" className="mt-6">
        <DataState query={metrics} skeleton={<FailoverCharts />}>
          {(data, meta) => <FailoverCharts m={data} meta={meta} />}
        </DataState>
      </section>
      <div className="mt-6">
        <GapNotice gap="settings-write" compact />
      </div>
    </>
  );
}

/** The window's failovers; without `m` (still loading) the same cards with placeholders. */
function FailoverCharts({ m, meta }: { m?: Metrics; meta?: OkMeta }) {
  const lines = m ? toLines(m.series.failoversByRoute, "route") : [];
  const reasons = m ? toBars(m.breakdowns.failovers, ["route", "reason", "method"]) : [];
  const source = meta?.source ?? "pending";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard
        title="Mid-answer failovers a minute, by route"
        source={source}
        chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(lines) ? <TimeSeries lines={lines} format={perMinute} label="Mid-answer failovers a minute by route" /> : <Quiet height={240} />}
        table={<SeriesTable lines={lines} format={perMinute} />}
      />
      <ChartCard
        title="Mid-answer failovers by why and how"
        description="Route · why the answering model stopped · how the next carried on"
        source={source}
        chart={
          m === undefined ? (
            <PlotLoading height={barsHeight(3)} />
          ) : reasons.length > 0 ? (
            <Bars bars={reasons} format={count} tone="failover" label="Mid-answer failovers by route, reason and method" />
          ) : (
            <Quiet height={barsHeight(3)} />
          )
        }
        table={<BarsTable bars={reasons} format={count} labelHeader="Route · reason · method" valueHeader="Failovers" />}
      />
    </div>
  );
}

function Quiet({ height }: { height: number }) {
  return <EmptyPlot height={height}>No mid-answer failovers in this window.</EmptyPlot>;
}

function RouteCard({ route, metrics }: { route: RouteView; metrics: { breakdowns: Record<string, Breakdown> } | undefined }) {
  const failovers = metrics?.breakdowns.failovers?.filter((row) => row.labels.route === route.name).reduce((sum, row) => sum + row.value, 0);
  const fallbacks = metrics?.breakdowns.fallbacks?.find((row) => row.labels.route === route.name)?.value;
  const good = routeGoodRatio(route.name, metrics?.breakdowns.requests);
  return (
    <Panel title={route.name} source="config" description={`${route.targets.length} targets, in the order they're tried`}>
      <div className="space-y-4">
        <RouteChain route={route} />
        <dl className="grid grid-cols-2 gap-3 border-t pt-3 text-sm sm:grid-cols-4 lg:grid-cols-7">
          <Fact label="Answer up to" value={`${count(route.maxOutputTokens)} tokens`} />
          <Fact label="Whole request within" value={ms(route.deadlineMs)} />
          <Fact label="Personal data" value={route.personalData === "redact" ? "redacted first" : "sent as is"} />
          <Fact label="On a refusal" value={route.onRefusal === "next" ? "try the next" : "return it"} />
          <Fact label="Went well" value={metrics === undefined ? "—" : percent(good, 1)} live />
          <Fact label="Mid-answer failovers" hint={FAILOVER_HINT} value={metrics === undefined ? "—" : count(failovers ?? 0)} live />
          <Fact label="Fallbacks" hint={FALLBACK_HINT} value={metrics === undefined ? "—" : count(fallbacks ?? 0)} live />
        </dl>
      </div>
    </Panel>
  );
}

function Fact({ label, value, hint, live = false }: { label: string; value: string; hint?: string; live?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground" title={hint}>
        {label}
        {live ? <span className="sr-only"> (in the window, from Prometheus)</span> : null}
        {hint ? <span className="sr-only">: {hint}</span> : null}
      </dt>
      <dd className="mt-0.5 tabular-nums">{value}</dd>
    </div>
  );
}
