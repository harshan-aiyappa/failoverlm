"use client";
import { cn } from "cn";
import { CircleCheck, CircleDashed, CircleHelp, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { Bar } from "@/components/charts/bars";
import { SeriesTable } from "@/components/charts/tables";
import { ChartCard } from "@/components/charts/chart-card";
import { DASHES, TimeSeries } from "@/components/charts/time-series";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Freshness } from "@/components/console/freshness";
import { MiniBars } from "@/components/console/mini-bars";
import { RangePicker, useRange, useRangeHref, windowWords } from "@/components/console/range-picker";
import { RouteChain } from "@/components/console/route-chain";
import { StatusDot } from "@/components/console/source-badge";
import { StatTile } from "@/components/console/stat-tile";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Metrics, Range, SourceStatus } from "@/lib/contracts";
import { FAILOVER_HINT } from "@/lib/counters";
import { count, ms, percent, perMinute, usd } from "@/lib/format";
import { BREAKS, spendBasis } from "@/lib/labels";
import { useColorOrder, useConfig, useMetrics, useStatus } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";
import { SLO } from "@/lib/slo";

export function OverviewView() {
  const [range] = useRange();
  const config = useConfig();
  const rangeHref = useRangeHref();
  const basis = config.data?.state === "ok" ? config.data.data.money?.budgetBasis : undefined;
  return (
    <>
      <PageHeader
        title="Overview"
        lead="How the gateway is doing: requests, the share that went well, mid-answer failovers and fallbacks, and what it spent."
        actions={
          <>
            <OverviewFreshness range={range} />
            <RangePicker />
          </>
        }
      />
      <GatewayStrip />
      <TrafficSection range={range} basis={basis} />
      <section aria-labelledby="routes" className="mt-4">
        <Panel
          title="Routes"
          headingId="routes"
          description="The order each route tries its targets in"
          source={config.data?.state === "ok" ? "config" : undefined}
          actions={
            <Link href={rangeHref("/routing")} className="inline-flex items-center text-xs text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11">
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
                    <RouteChain route={route} compact longest={Math.max(...c.routes.map((r) => r.targets.length))} />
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

/**
 * The metrics are read here and in the freshness line, not in the page: a 30 s poll then renders
 * these two again, not the header, the gateway strip or the routes. TanStack shares the one query.
 */
function OverviewFreshness({ range }: { range: Range }) {
  const metrics = useMetrics("overview", range);
  return <Freshness data={metrics.data} />;
}

function TrafficSection({ range, basis }: { range: Range; basis: string | undefined }) {
  const metrics = useMetrics("overview", range);
  return (
    <section aria-labelledby="traffic" className="mt-4">
      <h2 id="traffic" className="sr-only">Traffic in the window</h2>
      <DataState query={metrics} skeleton={<Traffic range={range} basis={basis} />}>
        {(m, meta) => <Traffic range={range} m={m} meta={meta} basis={basis} />}
      </DataState>
    </section>
  );
}

/** Plot heights, so the loading state takes the room the charts will. */
const PLOT = 240;

/** What the share is made of: judged requests (good and bad), and those left out (excluded). */
export interface SliCounts {
  good: number;
  bad: number;
  excluded: number;
}

const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/**
 * The words under the share: what it is made of, and the target it is judged against, over a longer
 * window than the one on screen. The verdict itself is the chip's, so it isn't read twice. `undefined`:
 * the share couldn't be read.
 */
export function sloHint(good: number | null | undefined, counts: SliCounts | undefined, range: Range): string {
  const target = `The SLO is ${percent(SLO.goodRatio, 1)} of judged requests over ${SLO.window} (${SLO.source}); this chip judges this window only.`;
  if (good === undefined) return "Couldn't read the share that went well: its query failed (the notice above says why).";
  const excluded = counts && counts.excluded > 0 ? `${plural(counts.excluded, "request was", "requests were")} excluded` : undefined;
  if (good === null) return excluded ? `No good or bad requests in this window; ${excluded}.` : "No good or bad requests in this window.";
  if (counts === undefined) return target;
  const judged = counts.good + counts.bad;
  return `${count(counts.good)} of ${plural(judged, "judged request", "judged requests")} went well in ${windowWords(range)}${excluded ? `, and ${excluded}` : ""}. ${target}`;
}

/** The SLI classes summed from the outcomes breakdown (its rows carry the class as the `sli` label). */
export function sliCounts(rows: { labels: Record<string, string>; value: number }[]): SliCounts {
  const counts: SliCounts = { good: 0, bad: 0, excluded: 0 };
  for (const row of rows) {
    const sli = row.labels.sli;
    if (sli === "good" || sli === "bad" || sli === "excluded") counts[sli] += Math.round(row.value);
  }
  return counts;
}

// A sentence as long as a typical hint, held invisible while the numbers load, so the cell keeps its height.
const LOADING_HINT = sloHint(0.99, { good: 100, bad: 1, excluded: 10 }, "1h");

// Excluded requests (refused, or the caller left) are neither good nor bad: the neutral, not a category colour.
const SLI_TONES = { good: "good", bad: "bad", excluded: "neutral" } as const;
const SLI_ORDER = ["good", "bad", "excluded"];
// Each outcome with its SLI class, so the rows explain the share above them; the kind only when the window has more than one.
const OUTCOME_LABELS = ["outcome", "sli"];
const OUTCOME_KIND_LABELS = ["kind", "outcome", "sli"];
const REASON_LABELS = ["reason"];
const BY_REASON = { colorBy: "reason" };

/** The overview's queries in words, for the notice that lists the ones that failed. */
const QUERY_NAMES: Record<string, string> = {
  requests: "requests",
  goodRatio: "the share that went well",
  failovers: "mid-answer failovers",
  fallbacks: "fallbacks",
  spendUsd: "spend",
  p95Ms: "duration p95",
  outcomes: "how requests ended",
  failoverReasons: "why failovers happened",
  requestsBySli: "requests a minute by SLI class",
  failoversByReason: "mid-answer failovers a minute",
  ttftP95ByModel: "time to first token by model",
};

/**
 * The window as a bento grid, sized by the room it has (container queries: the sidebar can be open or
 * shut), not by the screen. Biggest first: whether the window went well, then four numbers, then the
 * product's one idea, mid-answer failovers, across the whole width, then the two charts. Reading order
 * is the visual order at every width: cells only span, they never move.
 *
 *   wide (12 columns)              middle (6)                  phone (2)
 *   [ SLI hero    ][ req ][spend]  [ SLI: share | outcomes ]    [   SLI   ]
 *   [ (two rows)  ][ p95 ][fallb]  [ requests ][ spend     ]    [req][spnd]
 *   [ failovers: summary | chart ] [ p95      ][ fallbacks ]    [p95][fall]
 *   [ SLI chart   ][ TTFT chart  ] [ failovers: summary|chart ] [failovers]
 *                                  [ SLI chart              ]   [SLI chart]
 *                                  [ TTFT chart             ]   [  TTFT   ]
 *
 * Without `m` (still loading) it draws the same cells with placeholders of the same size, so nothing
 * moves when the numbers arrive. A query that failed shows "—" or says so in its cell, never a zero
 * or "none": the notice above the grid lists it.
 */
function Traffic({ range, m, meta, basis }: { range: Range; m?: Metrics; meta?: OkMeta; basis?: string }) {
  const { models } = useColorOrder();
  const sliLines = useLines(m?.series.requestsBySli, "sli", SLI_TONES, SLI_ORDER);
  const reasonLines = useLines(m?.series.failoversByReason, "reason", undefined, BREAKS);
  // Reasons are failovers, so they're drawn in the failover violet (as on Routing), each with its own stroke:
  // no reason borrows a model's colour from the chart below it.
  const failoverLines = useMemo(() => reasonLines.map((line) => ({ ...line, tone: "failover" as const, dash: DASHES[Math.max(0, BREAKS.indexOf(line.key)) % DASHES.length] })), [reasonLines]);
  const ttftLines = useLines(m?.series.ttftP95ByModel, "model", undefined, models);
  const outcomeRows = m?.breakdowns.outcomes;
  const outcomeLabels = useMemo(() => (new Set(outcomeRows?.map((row) => row.labels.kind)).size > 1 ? OUTCOME_KIND_LABELS : OUTCOME_LABELS), [outcomeRows]);
  const outcomes = useBars(outcomeRows, outcomeLabels);
  const counts = useMemo(() => (outcomeRows === undefined ? undefined : sliCounts(outcomeRows)), [outcomeRows]);
  const reasons = useBars(m?.breakdowns.failoverReasons, REASON_LABELS, BY_REASON);
  const source = meta?.source ?? "pending";
  const plot = (ready: boolean, chart: ReactNode, empty: ReactNode) => (m === undefined ? <PlotLoading height={PLOT} /> : ready ? chart : empty);
  const stat = (key: keyof Metrics["stats"], show: (stats: Metrics["stats"]) => string) => (m === undefined ? null : key in m.failed ? "—" : show(m.stats));
  return (
    <div className="@container">
      {m ? <FailedQueries failed={m.failed} /> : null}
      <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-6 @2xl:gap-4 @4xl:grid-cols-12 @4xl:grid-rows-[1fr_1fr]">
        <SloHero m={m} range={range} outcomes={outcomes} counts={counts} className="col-span-2 @2xl:col-span-6 @4xl:row-span-2" />
        <StatTile label="Requests" value={stat("requests", (s) => count(s.requests ?? 0))} hint={`in ${windowWords(range)}`} className="@2xl:col-span-3" />
        <StatTile label="Spend" value={stat("spendUsd", (s) => usd(s.spendUsd ?? 0))} hint={spendBasis(basis)} className="@2xl:col-span-3" />
        <StatTile label="Duration, p95" value={stat("p95Ms", (s) => ms(s.p95Ms))} hint="as the caller waited" className="@2xl:col-span-3" />
        <StatTile label="Fallbacks" value={stat("fallbacks", (s) => count(s.fallbacks ?? 0))} hint="the first target couldn't answer, so a later one did" className="@2xl:col-span-3" />
        <ChartCard
          level={3}
          title="Mid-answer failovers"
          description="How many, why, and when in this window"
          source={source}
          className="col-span-2 @2xl:col-span-6 @4xl:col-span-12"
          aside={<FailoverSummary m={m} range={range} reasons={reasons} />}
          chart={plot(hasPoints(failoverLines), <TimeSeries lines={failoverLines} format={perMinute} label="Mid-answer failovers a minute by reason" />, <NoData what="No mid-answer failovers in this window." />)}
          table={<SeriesTable lines={failoverLines} format={perMinute} />}
        />
        <ChartCard
          level={3}
          title="Requests a minute, by SLI class"
          description="Good, bad and excluded (refused by the gateway, or the caller left)"
          source={source}
          className="col-span-2 @2xl:col-span-6"
          chart={plot(hasPoints(sliLines), <TimeSeries lines={sliLines} format={perMinute} label="Requests a minute by SLI class" />, <NoData />)}
          table={<SeriesTable lines={sliLines} format={perMinute} />}
        />
        <ChartCard
          level={3}
          title="Time to first token, p95, by model"
          source={source}
          className="col-span-2 @2xl:col-span-6"
          chart={plot(hasPoints(ttftLines), <TimeSeries lines={ttftLines} format={ms} colorKeys={models} label="Time to first token p95 by model" />, <NoData />)}
          table={<SeriesTable lines={ttftLines} format={ms} />}
        />
      </div>
      {/* A footnote on the source, under the grid: arriving with the data, it moves nothing above it. */}
      {meta?.note ? <p className="mt-3 text-xs text-muted-foreground">{meta.note}</p> : null}
    </div>
  );
}

type Verdict = "meets" | "below" | "none" | "unread";

/**
 * The hero: did the window go well? The share of judged requests that went well, in the largest type on
 * the page, a verdict against the target in an icon and words (never colour alone), and how the
 * window's requests ended, each with its class, which is what the share is made of. Where the cell is
 * the grid's full width (middle), the share and the outcomes sit side by side.
 */
function SloHero({ m, range, outcomes, counts, className }: { m?: Metrics; range: Range; outcomes: Bar[]; counts?: SliCounts; className?: string }) {
  const good = m?.stats.goodRatio;
  // Words: the rows in plain words. Values: the gateway's own values (outcome · SLI class), as in its metrics and logs.
  const [rowLabels, setRowLabels] = useState<"words" | "values">("words");
  const verdict: Verdict | undefined =
    m === undefined ? undefined : good === undefined || "goodRatio" in m.failed ? "unread" : good === null ? "none" : good >= SLO.goodRatio ? "meets" : "below";
  return (
    <div
      data-rise
      data-slo-hero
      data-verdict={verdict}
      className={cn(
        "relative flex min-w-0 flex-col gap-4 overflow-hidden rounded-xl bg-card p-4 ring-1 ring-foreground/10 @2xl:grid @2xl:grid-cols-2 @2xl:gap-x-8 @4xl:flex",
        // A soft wash of a fixed size behind the verdict chip only, away from the text.
        verdict === "meets" && "bg-[radial-gradient(circle_14rem_at_100%_0%,var(--good-tint),transparent)]",
        verdict === "below" && "bg-[radial-gradient(circle_14rem_at_100%_0%,var(--bad-tint),transparent)]",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 @2xl:col-span-2">
        <h3 className="text-xs font-normal text-muted-foreground">Went well (SLI)</h3>
        {verdict === undefined ? <span aria-hidden="true" className="-my-1.5 h-6.5 w-28 animate-pulse rounded-full bg-muted" /> : <VerdictChip verdict={verdict} />}
      </div>
      <div>
        <p
          className={cn(
            "text-5xl leading-none font-semibold tracking-tight @2xl:text-6xl",
            verdict === "meets" && "text-good",
            verdict === "below" && "text-bad",
            verdict === "unread" && "text-muted-foreground",
          )}
        >
          {/* A span, not <Skeleton> (a div): it sits inside the value's <p>. */}
          {m === undefined ? <span aria-hidden="true" className="inline-block h-12 w-44 animate-pulse rounded-md bg-muted align-middle" /> : verdict === "unread" ? "—" : percent(good, 2)}
        </p>
        <p className="mt-3 min-h-[3lh] max-w-prose text-sm text-pretty text-muted-foreground">
          {m === undefined ? (
            <span aria-hidden="true" className="invisible">
              {LOADING_HINT}
            </span>
          ) : (
            sloHint(verdict === "unread" ? undefined : good, "outcomes" in m.failed ? undefined : counts, range)
          )}
        </p>
      </div>
      <div className="mt-auto @2xl:mt-0 @4xl:mt-auto">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p id="outcome-rows" className="text-xs font-medium">
            How requests ended
          </p>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            spacing={0}
            value={rowLabels}
            onValueChange={(value) => value && setRowLabels(value as "words" | "values")}
            aria-label="Label the rows with"
            disabled={m === undefined || outcomes.length === 0}
          >
            <ToggleGroupItem value="words" className="px-2 text-xs">
              Words
            </ToggleGroupItem>
            <ToggleGroupItem value="values" className="px-2 text-xs">
              Values
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        {m === undefined ? (
          <MiniBarsLoading rows={3} />
        ) : "outcomes" in m.failed ? (
          <Unread />
        ) : outcomes.length > 0 ? (
          <MiniBars bars={outcomes} format={count} show={rowLabels} label={`How requests ended in ${windowWords(range)}`} />
        ) : (
          <p className="text-xs text-muted-foreground">
            No requests in this window. Send one from the{" "}
            <Link href="/playground" className="text-primary underline underline-offset-4">
              Failover playground
            </Link>
            .
          </p>
        )}
      </div>
    </div>
  );
}

const VERDICT: Record<Verdict, { label: string; icon: typeof CircleCheck; className: string }> = {
  meets: { label: "Meets SLO", icon: CircleCheck, className: "border-good/40 text-good" },
  below: { label: "Below SLO", icon: TriangleAlert, className: "border-bad/40 text-bad" },
  none: { label: "Nothing to judge", icon: CircleDashed, className: "text-muted-foreground" },
  unread: { label: "Couldn't judge", icon: CircleHelp, className: "border-warn/40 text-warn" },
};

function VerdictChip({ verdict }: { verdict: Verdict }) {
  const { label, icon: Icon, className } = VERDICT[verdict];
  return (
    // Negative margins: the chip is taller than the label beside it, and mustn't push the cell's first line down.
    <span data-verdict-chip className={cn("-my-1.5 inline-flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs font-medium", className)}>
      <Icon aria-hidden="true" className="size-3.5" />
      {label}
    </span>
  );
}

/**
 * Beside the failover chart: how many in the window, what one is, and why they happened, each reason
 * in its colour from the chart. A rule in the failover colour marks it as the same story as the chart,
 * the backdrop and the playground's hand-over.
 */
function FailoverSummary({ m, range, reasons }: { m?: Metrics; range: Range; reasons: Bar[] }) {
  const rangeHref = useRangeHref();
  const unread = m !== undefined && "failovers" in m.failed;
  return (
    <div className="flex min-w-0 flex-col gap-4 border-l-2 border-failover pl-4">
      <div>
        <p className={cn("text-4xl leading-none font-semibold tracking-tight", unread ? "text-muted-foreground" : "text-failover")}>
          {/* After the chart's toggles, a bare number would be read without saying what it counts. */}
          <span className="sr-only">Mid-answer failovers: </span>
          {m === undefined ? <span aria-hidden="true" className="inline-block h-9 w-16 animate-pulse rounded-md bg-muted align-middle" /> : unread ? "—" : count(m.stats.failovers ?? 0)}
        </p>
        <p className="mt-1.5 text-xs text-muted-foreground">in {windowWords(range)}</p>
      </div>
      <p className="text-xs text-pretty text-muted-foreground">{FAILOVER_HINT}</p>
      <div>
        <p className="mb-2 text-xs font-medium">Why they happened</p>
        {m === undefined ? (
          <MiniBarsLoading rows={3} />
        ) : "failoverReasons" in m.failed ? (
          <Unread />
        ) : reasons.length > 0 ? (
          <MiniBars bars={reasons} format={count} colorOf={failoverViolet} label={`Mid-answer failovers by reason in ${windowWords(range)}`} />
        ) : (
          <p className="text-xs text-muted-foreground">None in this window.</p>
        )}
      </div>
      <Link href={rangeHref("/routing")} className="inline-flex min-h-6 items-center self-start text-xs text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11">
        Failovers by route
      </Link>
    </div>
  );
}

const failoverViolet = () => "var(--failover)";

/** In place of a breakdown whose query failed: not "none", which would say nothing happened. */
function Unread() {
  return <p className="text-xs text-warn">Couldn&apos;t load: its query failed (the notice above says why).</p>;
}

/** Placeholder rows the height of MiniBars rows. */
function MiniBarsLoading({ rows }: { rows: number }) {
  return (
    <div aria-hidden="true" className="space-y-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="space-y-1">
          <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-1 animate-pulse rounded-full bg-muted" />
        </div>
      ))}
    </div>
  );
}

function NoData({ what = "No data in this window." }: { what?: string }) {
  return <EmptyPlot height={PLOT}>{what}</EmptyPlot>;
}

function FailedQueries({ failed }: { failed: Record<string, string> }) {
  const entries = Object.entries(failed);
  if (entries.length === 0) return null;
  return (
    <p role="status" className="mb-3 rounded-md border border-warn/40 bg-warn-tint px-3 py-2 text-xs text-warn">
      {entries.length} {entries.length === 1 ? "query" : "queries"} failed and {entries.length === 1 ? "is" : "are"} left out:{" "}
      {entries.map(([name, why]) => `${QUERY_NAMES[name] ?? name} (${why})`).join("; ")}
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
