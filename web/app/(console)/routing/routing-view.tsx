"use client";
import { cn } from "cn";
import { Bars, barsHeight } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { ConfigCaveat } from "@/components/console/config-caveat";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Freshness } from "@/components/console/freshness";
import { RangePicker, useRange, windowWords } from "@/components/console/range-picker";
import { SourceBadge } from "@/components/console/source-badge";
import { RouteChain } from "@/components/console/route-chain";
import type { Breakdown, Metrics, Range, RouteView } from "@/lib/contracts";
import { FAILOVER_HINT, FALLBACK_HINT } from "@/lib/counters";
import { count, ms, percent, perMinute, plural } from "@/lib/format";
import { useColorOrder, useConfig, useMetrics } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";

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
        actions={
          <>
            <Freshness data={metrics.data} />
            <RangePicker />
          </>
        }
      />
      <DataState query={config}>
        {(c) => (
          <div className="space-y-4">
            <ConfigCaveat modifiedAt={c.modifiedAt} />
            {c.routes.map((route) => (
              <RouteCard key={route.name} route={route} metrics={m} range={range} />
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

const FAILOVER_LABELS = ["route", "reason", "method"];

/** The window's failovers; without `m` (still loading) the same cards with placeholders. */
function FailoverCharts({ m, meta }: { m?: Metrics; meta?: OkMeta }) {
  const { routes } = useColorOrder();
  const lines = useLines(m?.series.failoversByRoute, "route", undefined, routes);
  const reasons = useBars(m?.breakdowns.failovers, FAILOVER_LABELS);
  const source = meta?.source ?? "pending";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard
        title="Mid-answer failovers a minute, by route"
        source={source}
        chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(lines) ? <TimeSeries lines={lines} format={perMinute} colorKeys={routes} label="Mid-answer failovers a minute by route" /> : <Quiet height={240} />}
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

function RouteCard({ route, metrics, range }: { route: RouteView; metrics: { breakdowns: Record<string, Breakdown> } | undefined; range: Range }) {
  const failovers = metrics?.breakdowns.failovers?.filter((row) => row.labels.route === route.name).reduce((sum, row) => sum + row.value, 0);
  const fallbacks = metrics?.breakdowns.fallbacks?.find((row) => row.labels.route === route.name)?.value;
  const good = routeGoodRatio(route.name, metrics?.breakdowns.requests);
  return (
    <Panel title={route.name} titleClassName="font-mono" source="config" description={`${plural(route.targets.length, "target")}, in the order they're tried`}>
      <div className="space-y-4">
        <RouteChain route={route} />
        {/* The card's badge says Config file, so the config's facts and the live numbers are kept apart,
            each under its own source. */}
        <dl className="grid grid-cols-2 gap-3 border-t pt-3 text-sm sm:grid-cols-4">
          <Fact label="Answer up to" value={`${count(route.maxOutputTokens)} tokens`} />
          <Fact label="Whole request within" value={ms(route.deadlineMs)} />
          <Fact label="Personal data" value={route.personalData === "redact" ? "redacted first" : "sent as is"} />
          <Fact label="On a refusal" value={route.onRefusal === "next" ? "try the next" : "return it"} />
        </dl>
        <div className="space-y-2 border-t pt-3">
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="first-letter:uppercase">{windowWords(range)}</span>
            <SourceBadge source="prometheus" />
          </p>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact label="Went well" value={metrics === undefined ? "—" : percent(good, 1)} live />
            <Fact
              label="Mid-answer failovers"
              hint={FAILOVER_HINT}
              value={metrics === undefined ? "—" : count(failovers ?? 0)}
              tone={failovers !== undefined && failovers > 0 ? "failover" : undefined}
              live
            />
            <Fact label="Fallbacks" hint={FALLBACK_HINT} value={metrics === undefined ? "—" : count(fallbacks ?? 0)} live />
          </dl>
        </div>
      </div>
    </Panel>
  );
}

function Fact({ label, value, hint, live = false, tone }: { label: string; value: string; hint?: string; live?: boolean; tone?: "failover" }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground" title={hint}>
        {label}
        {live ? <span className="sr-only"> (in the window, from Prometheus)</span> : null}
        {hint ? <span className="sr-only">: {hint}</span> : null}
      </dt>
      {/* Violet when a failover happened, as on Overview. */}
      <dd className={cn("mt-0.5 tabular-nums", tone === "failover" && "text-failover")}>{value}</dd>
    </div>
  );
}
