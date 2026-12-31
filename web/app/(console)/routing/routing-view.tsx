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
  // Why the cards have no live numbers, when Prometheus can't give them: said on each card, not only at the bottom.
  const down = metrics.isError ? "error" : metrics.data !== undefined && metrics.data.state !== "ok" ? metrics.data.state : null;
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
            {/* Visible, not only in a tooltip: touch has no hover. */}
            <p className="max-w-[75ch] text-xs text-muted-foreground">
              <span className="font-medium text-failover">Failover:</span> an answer broke part way and the next target carried it on.{" "}
              <span className="font-medium text-foreground">Fallback:</span> the first target couldn&apos;t answer, so a later one answered from the start.
            </p>
            {c.routes.map((route) => (
              <RouteCard key={route.name} route={route} longest={Math.max(...c.routes.map((r) => r.targets.length))} metrics={m} down={down} range={range} />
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

// The method is in each route's chain above; three parts made the labels too long to read.
const FAILOVER_LABELS = ["route", "reason"];

/** The window's failovers; without `m` (still loading) the same cards with placeholders. */
function FailoverCharts({ m, meta }: { m?: Metrics; meta?: OkMeta }) {
  const { routes } = useColorOrder();
  const lines = useLines(m?.series.failoversByRoute, "route", undefined, routes);
  const reasons = useBars(m?.breakdowns.failovers, FAILOVER_LABELS);
  const source = meta?.source ?? "pending";
  return (
    // One under the other: a short bar chart beside a 240 px plot left a void above it.
    <div className="grid gap-4">
      <ChartCard
        title="Mid-answer failovers a minute, by route"
        source={source}
        chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(lines) ? <TimeSeries lines={lines} format={perMinute} colorKeys={routes} label="Mid-answer failovers a minute by route" /> : <Quiet height={240} />}
        table={<SeriesTable lines={lines} format={perMinute} />}
      />
      <ChartCard
        title="Mid-answer failovers by route and why"
        description="Route · why the answering model stopped"
        source={source}
        chart={
          m === undefined ? (
            <PlotLoading height={barsHeight(3)} />
          ) : reasons.length > 0 ? (
            <Bars bars={reasons} format={count} tone="failover" label="Mid-answer failovers by route and reason" />
          ) : (
            <Quiet height={barsHeight(3)} />
          )
        }
        table={<BarsTable bars={reasons} format={count} labelHeader="Route · reason" valueHeader="Failovers" />}
      />
    </div>
  );
}

function Quiet({ height }: { height: number }) {
  return <EmptyPlot height={height}>No mid-answer failovers in this window.</EmptyPlot>;
}

function RouteCard({ route, longest, metrics, down, range }: { route: RouteView; longest: number; metrics: { breakdowns: Record<string, Breakdown> } | undefined; down: string | null; range: Range }) {
  const failovers = metrics?.breakdowns.failovers?.filter((row) => row.labels.route === route.name).reduce((sum, row) => sum + row.value, 0);
  const fallbacks = metrics?.breakdowns.fallbacks?.find((row) => row.labels.route === route.name)?.value;
  const good = routeGoodRatio(route.name, metrics?.breakdowns.requests);
  return (
    <Panel title={route.name} titleClassName="font-mono" source="config" description={route.tiers !== null ? "Picks one of two routes per request, by how hard it looks" : `${plural(route.targets.length, "target")}, in the order they're tried`}>
      <div className="space-y-4">
        <RouteChain route={route} longest={longest} />
        {/* The card's badge says Config file, so the config's facts and the live numbers are kept apart,
            each under its own source. */}
        <dl className="grid grid-cols-2 gap-3 border-t pt-3 text-sm sm:grid-cols-4">
          <Fact label="Answer up to" value={`${count(route.maxOutputTokens)} tokens`} />
          <Fact label="Whole request within" value={ms(route.deadlineMs)} />
          <Fact label="Personal data" value={route.personalData === "redact" ? "redacted first" : "sent as is"} />
          <Fact label="On a refusal" value={route.onRefusal === "next" ? "try the next" : "return it"} />
        </dl>
        {down !== null ? (
          <p className="border-t pt-3 text-xs text-muted-foreground">
            No live numbers: Prometheus {down === "not_connected" ? "isn't connected" : "didn't answer"} (details below).
          </p>
        ) : (
        <div className="space-y-2 border-t pt-3">
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="first-letter:uppercase">{windowWords(range)}</span>
            <SourceBadge source="prometheus" />
          </p>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Fact label="Went well" value={metrics === undefined ? "—" : percent(good, 2)} />
            <Fact
              label="Mid-answer failovers"
              hint={FAILOVER_HINT}
              value={metrics === undefined ? "—" : count(failovers ?? 0)}
              tone={failovers !== undefined && failovers > 0 ? "failover" : undefined}
            />
            <Fact label="Fallbacks" hint={FALLBACK_HINT} value={metrics === undefined ? "—" : count(fallbacks ?? 0)} />
          </dl>
        </div>
        )}
      </div>
    </Panel>
  );
}

function Fact({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "failover" }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground" title={hint}>
        {label}
        {hint ? <span className="sr-only">: {hint}</span> : null}
      </dt>
      {/* Violet when a failover happened, as on Overview. */}
      <dd className={cn("mt-0.5 tabular-nums", tone === "failover" && "text-failover")}>{value}</dd>
    </div>
  );
}
