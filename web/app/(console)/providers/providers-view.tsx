"use client";
import { cn } from "cn";
import { Cloud, HardDrive, KeyRound, ShieldCheck, ShieldX } from "lucide-react";
import { Bars, barsHeight } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Freshness } from "@/components/console/freshness";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import type { Breakdown, Metrics, ProviderView } from "@/lib/contracts";
import { count, ms, percent } from "@/lib/format";
import { useColorOrder, useConfig, useMetrics } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";

interface Counts {
  attempts: number;
  ok: number;
  failed: number;
  /** Attempts the caller walked away from: neither a success nor the provider's failure. */
  closed: number;
  skipped: number;
}

/** Attempts by result for one provider: ok, failed (before or during the answer), skipped (breaker or budget). */
export function behaviourOf(provider: string, attempts: Breakdown | undefined): Counts {
  const rows = (attempts ?? []).filter((row) => row.labels.provider === provider);
  const sum = (match: (result: string) => boolean) => rows.filter((row) => match(row.labels.result ?? "")).reduce((total, row) => total + row.value, 0);
  const skipped = sum((r) => r.startsWith("skipped_"));
  const ok = sum((r) => r === "ok");
  const closed = sum((r) => r === "client_closed");
  const all = sum(() => true);
  return { attempts: all - skipped, ok, failed: all - skipped - ok - closed, closed, skipped };
}

export function ProvidersView() {
  const [range] = useRange();
  const config = useConfig();
  const metrics = useMetrics("providers", range);
  const attempts = metrics.data?.state === "ok" ? metrics.data.data.breakdowns.attempts : undefined;
  return (
    <>
      <PageHeader
        title="Providers"
        lead="Each upstream the gateway can call: where it is, the limits it's held to, and how its attempts ended in the window."
        actions={
          <>
            <Freshness data={metrics.data} />
            <RangePicker />
          </>
        }
      />
      <DataState query={config}>
        {(c) => (
          <ul className="grid gap-4 md:grid-cols-2" aria-label="Providers">
            {c.providers.map((provider) => (
              // A card left alone on the last row takes the whole row, rather than leaving half of it empty.
              <li key={provider.name} className="md:last:odd:col-span-2">
                <ProviderCard provider={provider} behaviour={metrics.isPending ? "pending" : attempts === undefined ? null : behaviourOf(provider.name, attempts)} />
              </li>
            ))}
          </ul>
        )}
      </DataState>
      <section aria-label="Behaviour in the window" className="mt-6 space-y-4">
        <DataState query={metrics} skeleton={<Behaviour />}>
          {(m, meta) => <Behaviour m={m} meta={meta} />}
        </DataState>
      </section>
    </>
  );
}

// Bars by model take the model's colour, so a model is one colour across the page.
const BY_MODEL = { colorBy: "model" };
const RESULT_LABELS = ["model", "result"];
const TTFT_LABELS = ["provider", "model"];
const BREAKER_LABELS = ["provider", "model", "from", "to"];
const wholePercent = (v: number) => percent(v, 0);
const tenthPercent = (v: number) => percent(v, 1);

/** The window's attempts by provider and model; without `m` (still loading) the same cards with placeholders. */
function Behaviour({ m, meta }: { m?: Metrics; meta?: OkMeta }) {
  const { models } = useColorOrder();
  const failure = useLines(m?.series.failureRateByModel, "model", undefined, models);
  const byResult = useBars(m?.breakdowns.attempts, RESULT_LABELS, BY_MODEL);
  const ttft = useBars(m?.breakdowns.ttftP95, TTFT_LABELS, BY_MODEL);
  const breaker = useBars(m?.breakdowns.breaker, BREAKER_LABELS);
  const source = meta?.source ?? "pending";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard
        title="Attempt failure rate, by model"
        description="Failed attempts ÷ attempts made (skipped ones aren't made)"
        source={source}
        // Line charts and bar charts each get rows of their own: a short bar chart beside a 240 px plot left a void above it.
        className="lg:col-span-2"
        chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(failure) ? <TimeSeries lines={failure} format={wholePercent} colorKeys={models} label="Attempt failure rate by model" /> : <Empty height={240} />}
        table={<SeriesTable lines={failure} format={tenthPercent} />}
      />
      <ChartCard
        title="Time to first token, p95"
        description="Per provider and model, over the window"
        source={source}
        align="top"
        chart={m === undefined ? <PlotLoading height={barsHeight(3)} /> : ttft.length > 0 ? <Bars bars={ttft} format={ms} colorKeys={models} label="Time to first token p95 by provider and model" /> : <Empty height={barsHeight(3)} />}
        table={<BarsTable bars={ttft} format={ms} labelHeader="Provider · model" valueHeader="p95" />}
      />
      <ChartCard
        title="Attempts by result"
        source={source}
        align="top"
        chart={m === undefined ? <PlotLoading height={barsHeight(4)} /> : byResult.length > 0 ? <Bars bars={byResult} format={count} colorKeys={models} label="Attempts by model and result" /> : <Empty height={barsHeight(4)} />}
        table={<BarsTable bars={byResult} format={count} labelHeader="Model · result" valueHeader="Attempts" />}
      />
      <Panel title="Circuit breaker changes" description="Each time a target's breaker changed state" source={source} className="lg:col-span-2">
        {m === undefined ? (
          <Skeleton aria-hidden="true" className="h-5 w-56" />
        ) : breaker.length > 0 ? (
          <BarsTable bars={breaker} format={count} labelHeader="Provider · model · from · to" valueHeader="Changes" />
        ) : (
          <p className="text-sm text-muted-foreground">No breaker changes in this window.</p>
        )}
        <div className="mt-4">
          <GapNotice gap="breaker-state" compact />
        </div>
      </Panel>
    </div>
  );
}

function Empty({ height }: { height: number }) {
  return <EmptyPlot height={height}>No attempts in this window.</EmptyPlot>;
}

function ProviderCard({ provider, behaviour }: { provider: ProviderView; behaviour: Counts | "pending" | null }) {
  return (
    <Panel
      title={provider.name}
      source="config"
      description={<span className="font-mono break-all">{provider.endpoint}</span>}
      actions={
        provider.local ? (
          <Badge variant="secondary" className="gap-1">
            <HardDrive aria-hidden="true" /> On this machine
          </Badge>
        ) : (
          <Badge variant="secondary" className="gap-1">
            <Cloud aria-hidden="true" /> Hosted
          </Badge>
        )
      }
      className="h-full"
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Fact label="Dialect" value={provider.dialect} />
        <Fact label="Used by" value={provider.routes.length === 0 ? "no route" : provider.routes.join(", ")} />
        <Fact label="First token within" value={ms(provider.firstTokenTimeoutMs)} />
        <Fact label="Gap between tokens" value={`under ${ms(provider.tokenGapTimeoutMs)}`} />
        <Fact
          label="API key"
          value={
            <span className="inline-flex items-center gap-1.5">
              <KeyRound aria-hidden="true" className="size-3.5 text-muted-foreground" />
              {provider.keyFromEnvironment ? "from the environment" : "none"}
            </span>
          }
        />
        <Fact
          label="Egress list"
          value={
            provider.egressAllowed === null ? (
              "no list in the config"
            ) : provider.egressAllowed ? (
              <span className="inline-flex items-center gap-1.5 text-good">
                <ShieldCheck aria-hidden="true" className="size-3.5" /> allowed
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-bad">
                <ShieldX aria-hidden="true" className="size-3.5" /> not on the list
              </span>
            )
          }
        />
      </dl>
      <div className="mt-4 border-t pt-3">
        {behaviour === "pending" ? (
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" aria-busy="true">
            <Fact label="Attempts" value={<Skeleton aria-hidden="true" className="h-5 w-10" />} />
            <Fact label="Answered" value={<Skeleton aria-hidden="true" className="h-5 w-12" />} />
            <Fact label="Failed" value={<Skeleton aria-hidden="true" className="h-5 w-12" />} />
            {/* The same hint as the counts below: it wraps to two lines, and without it the cards grew when the data came. */}
            <Fact label="Skipped" value={<Skeleton aria-hidden="true" className="h-5 w-8" />} hint={SKIPPED_HINT} />
          </dl>
        ) : behaviour === null ? (
          <p className="text-xs text-muted-foreground">Attempt counts need the metrics source.</p>
        ) : behaviour.attempts === 0 && behaviour.skipped === 0 ? (
          <p className="text-xs text-muted-foreground">No attempts in this window.</p>
        ) : (
          <ProviderCounts behaviour={behaviour} />
        )}
      </div>
    </Panel>
  );
}

/**
 * Which provider is flaky: its failures next to its answers. Shares leave out attempts the caller walked
 * away from, which say nothing about the provider. The hints are visible text: a title is never seen on touch.
 */
const SKIPPED_HINT = "breaker open or no budget";

export function ProviderCounts({ behaviour }: { behaviour: Counts }) {
  const judged = behaviour.attempts - behaviour.closed;
  const share = (n: number) => (judged <= 0 ? "—" : percent(n / judged, 1));
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      <Fact label="Attempts" value={count(behaviour.attempts)} hint={behaviour.closed > 0 ? `${count(behaviour.closed)} caller left` : undefined} />
      <Fact label="Answered" value={share(behaviour.ok)} />
      <Fact
        label="Failed"
        value={
          <span className={cn(behaviour.failed > 0 && "text-bad")}>
            {count(behaviour.failed)}
            {judged > 0 ? <span className="text-muted-foreground"> ({share(behaviour.failed)})</span> : null}
          </span>
        }
      />
      <Fact label="Skipped" value={count(behaviour.skipped)} hint={SKIPPED_HINT} />
    </dl>
  );
}

function Fact({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{value}</dd>
      {hint ? <dd className="text-[11px] leading-tight text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}
