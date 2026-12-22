"use client";
import { Cloud, HardDrive, KeyRound, ShieldCheck, ShieldX } from "lucide-react";
import { Bars } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState } from "@/components/console/data-state";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { Badge } from "@/components/ui/badge";
import type { Breakdown, ProviderView } from "@/lib/contracts";
import { count, ms, percent } from "@/lib/format";
import { useConfig, useMetrics } from "@/lib/queries";
import { hasPoints, toBars, toLines } from "@/lib/series";

interface Behaviour {
  attempts: number;
  ok: number;
  failed: number;
  skipped: number;
}

/** Attempts by result for one provider: ok, failed (before or during the answer), skipped (breaker or budget). */
export function behaviourOf(provider: string, attempts: Breakdown | undefined): Behaviour {
  const rows = (attempts ?? []).filter((row) => row.labels.provider === provider);
  const sum = (match: (result: string) => boolean) => rows.filter((row) => match(row.labels.result ?? "")).reduce((total, row) => total + row.value, 0);
  const skipped = sum((r) => r.startsWith("skipped_"));
  const ok = sum((r) => r === "ok");
  const closed = sum((r) => r === "client_closed");
  const all = sum(() => true);
  return { attempts: all - skipped, ok, failed: all - skipped - ok - closed, skipped };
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
        actions={<RangePicker />}
      />
      <DataState query={config}>
        {(c) => (
          <ul className="grid gap-4 md:grid-cols-2" aria-label="Providers">
            {c.providers.map((provider) => (
              <li key={provider.name}>
                <ProviderCard provider={provider} behaviour={attempts === undefined ? null : behaviourOf(provider.name, attempts)} />
              </li>
            ))}
          </ul>
        )}
      </DataState>
      <section aria-label="Behaviour in the window" className="mt-6 space-y-4">
        <DataState query={metrics}>
          {(m, meta) => {
            const failure = toLines(m.series.failureRateByModel, "model");
            const byResult = toBars(m.breakdowns.attempts, ["model", "result"]);
            const ttft = toBars(m.breakdowns.ttftP95, ["provider", "model"]);
            const breaker = toBars(m.breakdowns.breaker, ["provider", "model", "from", "to"]);
            return (
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard
                  title="Attempt failure rate, by model"
                  description="Failed attempts ÷ attempts made (skipped ones aren't made)"
                  source={meta.source}
                  chart={hasPoints(failure) ? <TimeSeries lines={failure} format={(v) => percent(v, 0)} label="Attempt failure rate by model" /> : <Empty />}
                  table={<SeriesTable lines={failure} format={(v) => percent(v, 1)} />}
                />
                <ChartCard
                  title="Time to first token, p95"
                  description="Per provider and model, over the window"
                  source={meta.source}
                  chart={ttft.length > 0 ? <Bars bars={ttft} format={ms} label="Time to first token p95 by provider and model" /> : <Empty />}
                  table={<BarsTable bars={ttft} format={ms} labelHeader="Provider · model" valueHeader="p95" />}
                />
                <ChartCard
                  title="Attempts by result"
                  source={meta.source}
                  chart={byResult.length > 0 ? <Bars bars={byResult} format={count} label="Attempts by model and result" /> : <Empty />}
                  table={<BarsTable bars={byResult} format={count} labelHeader="Model · result" valueHeader="Attempts" />}
                />
                <Panel title="Circuit breaker changes" description="Each time a target's breaker changed state" source={meta.source}>
                  {breaker.length > 0 ? (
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
          }}
        </DataState>
      </section>
    </>
  );
}

function Empty() {
  return <p className="flex h-32 items-center justify-center rounded-lg bg-tracks text-sm text-muted-foreground">No attempts in this window.</p>;
}

function ProviderCard({ provider, behaviour }: { provider: ProviderView; behaviour: Behaviour | null }) {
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
        {behaviour === null ? (
          <p className="text-xs text-muted-foreground">Attempt counts need the metrics source.</p>
        ) : behaviour.attempts === 0 && behaviour.skipped === 0 ? (
          <p className="text-xs text-muted-foreground">No attempts in this window.</p>
        ) : (
          <dl className="grid grid-cols-3 gap-2 text-sm">
            <Fact label="Attempts" value={count(behaviour.attempts)} />
            <Fact label="Answered" value={behaviour.attempts === 0 ? "—" : percent(behaviour.ok / behaviour.attempts, 1)} />
            <Fact label="Skipped" value={count(behaviour.skipped)} hint="breaker open or no budget" />
          </dl>
        )}
      </div>
    </Panel>
  );
}

function Fact({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words" title={hint}>
        {value}
      </dd>
    </div>
  );
}
