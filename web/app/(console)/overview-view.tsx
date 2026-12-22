"use client";
import Link from "next/link";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { Bars } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState } from "@/components/console/data-state";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { RouteChain } from "@/components/console/route-chain";
import { StatusDot } from "@/components/console/source-badge";
import { StatTile } from "@/components/console/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceStatus } from "@/lib/contracts";
import { count, ms, percent, usd } from "@/lib/format";
import { useConfig, useMetrics, useStatus } from "@/lib/queries";
import { hasPoints, toBars, toLines } from "@/lib/series";
import { SLO } from "@/lib/slo";

const perMinute = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}/min`;

export function OverviewView() {
  const [range] = useRange();
  const metrics = useMetrics("overview", range);
  const config = useConfig();
  return (
    <>
      <PageHeader
        title="Overview"
        lead="How the gateway is doing: requests, the share that went well, the failovers that saved an answer, and what it spent."
        actions={<RangePicker />}
      />
      <GatewayStrip />
      <section aria-labelledby="traffic" className="mt-6 space-y-4">
        <h2 id="traffic" className="sr-only">Traffic in the window</h2>
        <DataState
          query={metrics}
          skeleton={
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-24" />
              ))}
            </div>
          }
        >
          {(m, meta) => {
            const sliLines = toLines(m.series.requestsBySli, "sli", { good: "good", bad: "bad" });
            const failoverLines = toLines(m.series.failoversByReason, "reason");
            const ttftLines = toLines(m.series.ttftP95ByModel, "model");
            const outcomes = toBars(m.breakdowns.outcomes, ["kind", "outcome"]);
            return (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                  <StatTile label="Requests" value={count(m.stats.requests ?? 0)} hint={`in the last ${range}`} />
                  <StatTile
                    label="Went well (SLI)"
                    value={percent(m.stats.goodRatio, 2)}
                    tone={m.stats.goodRatio === null || m.stats.goodRatio === undefined ? undefined : m.stats.goodRatio >= SLO.goodRatio ? "good" : "bad"}
                    hint={`good ÷ (good + bad); the SLO (${SLO.source}) is ${percent(SLO.goodRatio, 1)} over ${SLO.window}`}
                  />
                  <StatTile label="Failovers" value={count(m.stats.failovers ?? 0)} tone="failover" hint="answers carried on by another model" />
                  <StatTile label="From a fallback" value={count(m.stats.fallbacks ?? 0)} hint="answered by a target after the first" />
                  <StatTile label="Duration, p95" value={ms(m.stats.p95Ms)} hint="as the caller waited" />
                  <StatTile label="Spend" value={usd(m.stats.spendUsd ?? 0)} hint="on the budget basis" />
                </div>
                {meta.note ? <p className="text-xs text-muted-foreground">{meta.note}</p> : null}
                <FailedQueries failed={m.failed} />
                <div className="grid gap-4 lg:grid-cols-2">
                  <ChartCard
                    title="Requests a minute, by SLI class"
                    description="Good, bad and excluded (refused by the gateway, or the caller left)"
                    source={meta.source}
                    chart={hasPoints(sliLines) ? <TimeSeries lines={sliLines} format={perMinute} label="Requests a minute by SLI class" /> : <NoData />}
                    table={<SeriesTable lines={sliLines} format={perMinute} />}
                  />
                  <ChartCard
                    title="Failovers a minute, by reason"
                    description="Why the model that was answering stopped"
                    source={meta.source}
                    chart={hasPoints(failoverLines) ? <TimeSeries lines={failoverLines} format={perMinute} label="Failovers a minute by reason" /> : <NoData what="No failovers in this window." />}
                    table={<SeriesTable lines={failoverLines} format={perMinute} />}
                  />
                  <ChartCard
                    title="Time to first token, p95, by model"
                    source={meta.source}
                    chart={hasPoints(ttftLines) ? <TimeSeries lines={ttftLines} format={ms} label="Time to first token p95 by model" /> : <NoData />}
                    table={<SeriesTable lines={ttftLines} format={ms} />}
                  />
                  <ChartCard
                    title="How requests ended"
                    description="Chat and prompt runs, by outcome"
                    source={meta.source}
                    chart={outcomes.length > 0 ? <Bars bars={outcomes} format={count} label="Requests by outcome" /> : <NoData />}
                    table={<BarsTable bars={outcomes} format={count} labelHeader="Kind · outcome" valueHeader="Requests" />}
                  />
                </div>
              </div>
            );
          }}
        </DataState>
      </section>
      <section aria-labelledby="routes" className="mt-6">
        <Panel
          title="Routes"
          description="The order each route tries its targets in"
          source={config.data?.state === "ok" ? "config" : undefined}
          actions={
            <Link href="/routing" className="text-xs text-primary underline-offset-4 hover:underline">
              Routing and failover
            </Link>
          }
        >
          <h2 id="routes" className="sr-only">Routes</h2>
          <DataState query={config} compactGap>
            {(c) => (
              <ul className="space-y-4">
                {c.routes.map((route) => (
                  <li key={route.name} className="space-y-2">
                    <p className="font-mono text-sm font-medium">{route.name}</p>
                    <RouteChain route={route} compact />
                  </li>
                ))}
              </ul>
            )}
          </DataState>
        </Panel>
      </section>
    </>
  );
}

function NoData({ what = "No data in this window." }: { what?: string }) {
  return <p className="flex h-40 items-center justify-center rounded-lg bg-tracks text-sm text-muted-foreground">{what}</p>;
}

function FailedQueries({ failed }: { failed: Record<string, string> }) {
  const entries = Object.entries(failed);
  if (entries.length === 0) return null;
  return (
    <p role="status" className="rounded-md border border-warn/40 bg-warn-tint px-3 py-2 text-xs text-warn">
      {entries.length} {entries.length === 1 ? "query" : "queries"} failed and {entries.length === 1 ? "is" : "are"} left out: {entries.map(([name, why]) => `${name} (${why})`).join("; ")}
    </p>
  );
}

function GatewayStrip() {
  const { data, isPending } = useStatus();
  if (isPending) return <Skeleton className="h-16 w-full" />;
  const g = data?.gateway;
  const word = (s: SourceStatus | undefined) => (s === undefined ? "checking" : !s.configured ? "not set" : s.reachable ? "connected" : "unreachable");
  const health = (s: SourceStatus | undefined) => (s === undefined || !s.configured ? "off" : s.reachable ? "ok" : "down");
  return (
    <div className="grid gap-px overflow-hidden rounded-xl border bg-border text-sm sm:grid-cols-3">
      <div className="bg-card p-3">
        <p className="text-xs text-muted-foreground">Gateway {g?.target ? <span className="font-mono">{g.target}</span> : null}</p>
        <p className="mt-1 font-medium">
          <StatusDot health={health(g)} label={g?.reachable ? `Up · /health in ${g.latencyMs ?? "?"} ms` : g?.detail ?? "checking"} />
        </p>
      </div>
      <div className="bg-card p-3">
        <p className="text-xs text-muted-foreground">Metrics (Prometheus)</p>
        <p className="mt-1 font-medium">
          <StatusDot health={health(data?.prometheus)} label={word(data?.prometheus)} />
        </p>
      </div>
      <div className="bg-card p-3">
        <p className="text-xs text-muted-foreground">Config file</p>
        <p className="mt-1 font-medium">
          <StatusDot health={health(data?.config)} label={data?.config.reachable ? data.config.detail ?? "read" : word(data?.config)} />
        </p>
      </div>
    </div>
  );
}
