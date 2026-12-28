"use client";
import Link from "next/link";
import { useMemo, type ReactNode } from "react";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { Bars, barsHeight } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Freshness } from "@/components/console/freshness";
import { RangePicker, useRange, windowWords } from "@/components/console/range-picker";
import { RouteChain } from "@/components/console/route-chain";
import { StatusDot } from "@/components/console/source-badge";
import { StatTile } from "@/components/console/stat-tile";
import type { Metrics, Range, SourceStatus } from "@/lib/contracts";
import { FAILOVER_HINT, FALLBACK_HINT } from "@/lib/counters";
import { count, ms, percent, perMinute, usd } from "@/lib/format";
import { BREAKS, spendBasis } from "@/lib/labels";
import { useColorOrder, useConfig, useMetrics, useStatus } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";
import { SLO } from "@/lib/slo";

export function OverviewView() {
  const [range] = useRange();
  const metrics = useMetrics("overview", range);
  const config = useConfig();
  const basis = config.data?.state === "ok" ? config.data.data.money?.budgetBasis : undefined;
  return (
    <>
      <PageHeader
        title="Overview"
        lead="How the gateway is doing: requests, the share that went well, the answers saved by a failover or a fallback, and what it spent."
        actions={
          <>
            <Freshness data={metrics.data} />
            <RangePicker />
          </>
        }
      />
      <GatewayStrip />
      <section aria-labelledby="traffic" className="mt-6 space-y-4">
        <h2 id="traffic" className="sr-only">Traffic in the window</h2>
        <DataState query={metrics} skeleton={<Traffic range={range} basis={basis} />}>
          {(m, meta) => <Traffic range={range} m={m} meta={meta} basis={basis} />}
        </DataState>
      </section>
      <section aria-labelledby="routes" className="mt-6">
        <Panel
          title="Routes"
          headingId="routes"
          description="The order each route tries its targets in"
          source={config.data?.state === "ok" ? "config" : undefined}
          actions={
            <Link href="/routing" className="text-xs text-primary underline-offset-4 hover:underline">
              Routing and failover
            </Link>
          }
        >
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

/** Plot heights, so the loading state takes the room the charts will. */
const PLOT = 240;

/**
 * The window's numbers. Without `m` (still loading) it draws the same tiles and cards with
 * placeholders where the numbers go, so nothing on the page moves when they arrive.
 */
/**
 * Says in words whether the window meets the SLO, so the colour isn't the only cue (WCAG 1.4.1), and
 * that the SLO itself is judged over a longer window than the one on screen.
 */
export function sloHint(good: number | null | undefined): string {
  if (good === undefined) return `The SLO is ${percent(SLO.goodRatio, 1)} of requests over ${SLO.window}.`;
  if (good === null) return "No good or bad requests in this window.";
  return `${good >= SLO.goodRatio ? "Meets" : "Below"} the ${percent(SLO.goodRatio, 1)} SLO in this window. The SLO is judged over ${SLO.window} (${SLO.source}).`;
}

// Excluded requests (refused, or the caller left) are neither good nor bad: the neutral, not a category colour.
const SLI_TONES = { good: "good", bad: "bad", excluded: "neutral" } as const;
const SLI_ORDER = ["good", "bad", "excluded"];
const OUTCOME_LABELS = ["kind", "outcome"];

function Traffic({ range, m, meta, basis }: { range: Range; m?: Metrics; meta?: OkMeta; basis?: string }) {
  const { models } = useColorOrder();
  const sliLines = useLines(m?.series.requestsBySli, "sli", SLI_TONES, SLI_ORDER);
  const failoverLines = useLines(m?.series.failoversByReason, "reason", undefined, BREAKS);
  const ttftLines = useLines(m?.series.ttftP95ByModel, "model", undefined, models);
  // Reasons take the colours after the models', so no colour means a model in one chart and a reason in the next.
  const reasonColors = useMemo(() => (models === undefined ? undefined : [...models, ...BREAKS]), [models]);
  const outcomes = useBars(m?.breakdowns.outcomes, OUTCOME_LABELS);
  const source = meta?.source ?? "pending";
  const plot = (ready: boolean, chart: ReactNode, empty: ReactNode, height = PLOT) => (m === undefined ? <PlotLoading height={height} /> : ready ? chart : empty);
  const good = m?.stats.goodRatio;
  return (
    <div className="space-y-4">
      {/* Three to a row until 2xl: at six, a 150 px tile wrapped its hint to five lines and stretched the row. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Requests" value={m ? count(m.stats.requests ?? 0) : null} hint={`in ${windowWords(range)}`} />
        <StatTile
          label="Went well (SLI)"
          value={m ? percent(good, 2) : null}
          tone={good === null || good === undefined ? undefined : good >= SLO.goodRatio ? "good" : "bad"}
          hint={sloHint(good)}
        />
        <StatTile label="Mid-answer failovers" value={m ? count(m.stats.failovers ?? 0) : null} tone="failover" hint={FAILOVER_HINT} />
        <StatTile label="Fallbacks" value={m ? count(m.stats.fallbacks ?? 0) : null} hint={FALLBACK_HINT} />
        <StatTile label="Duration, p95" value={m ? ms(m.stats.p95Ms) : null} hint="as the caller waited" />
        <StatTile label="Spend" value={m ? usd(m.stats.spendUsd ?? 0) : null} hint={spendBasis(basis)} />
      </div>
      {m ? <FailedQueries failed={m.failed} /> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          level={3}
          title="Requests a minute, by SLI class"
          description="Good, bad and excluded (refused by the gateway, or the caller left)"
          source={source}
          chart={plot(hasPoints(sliLines), <TimeSeries lines={sliLines} format={perMinute} label="Requests a minute by SLI class" />, <NoData />)}
          table={<SeriesTable lines={sliLines} format={perMinute} />}
        />
        <ChartCard
          level={3}
          title="Mid-answer failovers a minute, by reason"
          description="Why the model that was answering stopped"
          source={source}
          chart={plot(hasPoints(failoverLines), <TimeSeries lines={failoverLines} format={perMinute} colorKeys={reasonColors} label="Mid-answer failovers a minute by reason" />, <NoData what="No mid-answer failovers in this window." />)}
          table={<SeriesTable lines={failoverLines} format={perMinute} />}
        />
        <ChartCard
          level={3}
          title="Time to first token, p95, by model"
          source={source}
          chart={plot(hasPoints(ttftLines), <TimeSeries lines={ttftLines} format={ms} colorKeys={models} label="Time to first token p95 by model" />, <NoData />)}
          table={<SeriesTable lines={ttftLines} format={ms} />}
        />
        <ChartCard
          level={3}
          title="How requests ended"
          description="Chat and prompt runs, by outcome"
          source={source}
          chart={plot(outcomes.length > 0, <Bars bars={outcomes} format={count} label="Requests by outcome" />, <NoData height={barsHeight(4)} />, barsHeight(4))}
          table={<BarsTable bars={outcomes} format={count} labelHeader="Kind · outcome" valueHeader="Requests" />}
        />
      </div>
      {/* A footnote on the source, under the charts: arriving with the data, it moves nothing above it. */}
      {meta?.note ? <p className="text-xs text-muted-foreground">{meta.note}</p> : null}
    </div>
  );
}

function NoData({ what = "No data in this window.", height = PLOT }: { what?: string; height?: number }) {
  return <EmptyPlot height={height}>{what}</EmptyPlot>;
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

/** Drawn at once, saying "checking" until the status arrives, so it never changes size. */
function GatewayStrip() {
  const { data } = useStatus();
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
