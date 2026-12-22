"use client";
import Link from "next/link";
import { Bars } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { DataState } from "@/components/console/data-state";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { StatTile } from "@/components/console/stat-tile";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import type { ConfigView } from "@/lib/contracts";
import { count, microsToUsd, pricePerM } from "@/lib/format";
import { useConfig, useMetrics } from "@/lib/queries";
import { hasPoints, toBars, toLines } from "@/lib/series";

export interface CapRow {
  id: string;
  tenant: string;
  /** null: the tenant's whole day. */
  feature: string | null;
  dailyMicros: number;
}

/** One row per cap: each tenant's daily cap, then each of its features' caps under it. */
export function capRows(money: ConfigView["money"]): CapRow[] {
  if (money === null) return [];
  return money.budgets.flatMap((budget) => [
    { id: budget.tenant, tenant: budget.tenant, feature: null, dailyMicros: budget.dailyMicros },
    ...budget.features.map((f) => ({ id: `${budget.tenant}/${f.feature}`, tenant: budget.tenant, feature: f.feature, dailyMicros: f.dailyMicros })),
  ]);
}

const col = columnsFor<CapRow>();
const columns = [
  col.accessor("tenant", { header: "Tenant", cell: (info) => <span className="font-mono text-[13px]">{info.getValue()}</span> }),
  col.accessor((row) => row.feature ?? "", {
    id: "feature",
    header: "Feature",
    cell: (info) => (info.getValue() === "" ? <span className="text-muted-foreground">whole tenant</span> : <span className="font-mono text-[13px]">{info.getValue()}</span>),
  }),
  col.accessor("dailyMicros", {
    header: "Cap a day",
    cell: (info) => microsToUsd(info.getValue()),
    meta: { className: "tabular-nums whitespace-nowrap" },
    enableGlobalFilter: false,
  }),
];

const perMinute = (v: number) => `${v < 10 ? v.toFixed(2) : Math.round(v)}/min`;

export function BudgetsView() {
  const [range] = useRange();
  const config = useConfig();
  const metrics = useMetrics("budgets", range);
  return (
    <>
      <PageHeader
        title="Budgets and limits"
        lead="Daily spend caps per tenant and per feature, from the config. A request that would go over is refused before any model is called; the counters reset at midnight UTC."
        actions={<RangePicker />}
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title="Caps in the config" source={config.data?.state === "ok" ? "config" : undefined}>
          <DataState query={config}>
            {(c) =>
              c.money === null ? (
                <Empty className="border">
                  <EmptyHeader>
                    <EmptyTitle>No budgets set</EmptyTitle>
                    <EmptyDescription>The config has no money section, so the gateway prices nothing and caps nothing. Add one to the config file and restart the gateway.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="space-y-3">
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-xs text-muted-foreground">Counted on</dt>
                      <dd className="mt-0.5">{c.money.budgetBasis === "shadow" ? "the shadow price" : "each model's own price"}</dd>
                    </div>
                    {c.money.shadowPrice ? (
                      <div>
                        <dt className="text-xs text-muted-foreground">Shadow price</dt>
                        <dd className="mt-0.5 tabular-nums">
                          {pricePerM(c.money.shadowPrice.inputMicrosPerMTok)} in, {pricePerM(c.money.shadowPrice.outputMicrosPerMTok)} out
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {c.money.budgets.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Prices are set, but no tenant has a cap: spend is counted and nothing is refused.</p>
                  ) : (
                    <DataTable columns={columns} data={capRows(c.money)} label="Budget caps" searchLabel="Search tenants and features" pageSize={10} />
                  )}
                </div>
              )
            }
          </DataState>
        </Panel>
        <div className="space-y-4">
          <GapNotice gap="budget-balance" />
          <Panel title="Rate limits" description="Requests a minute, per key">
            <p className="text-sm text-muted-foreground">
              Each tenant key can carry its own limit (the <span className="font-mono">--rate</span> flag when it&apos;s made); a request over it gets a 429 with a
              Retry-After. Limits live with the keys, so they&apos;re listed on{" "}
              <Link href="/keys" className="text-foreground underline underline-offset-4 hover:text-primary">
                API keys
              </Link>
              .
            </p>
          </Panel>
        </div>
      </div>
      <section aria-labelledby="refusals" className="mt-6">
        <h2 id="refusals" className="mb-3 text-sm font-medium">
          Refused for budget, in the window
        </h2>
        <DataState query={metrics}>
          {(m, meta) => {
            const lines = toLines(m.series.denialsPerMinute, "scope");
            const bars = toBars(m.breakdowns.denials, ["route", "scope"]);
            return (
              <div className="grid gap-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)]">
                <StatTile label="Requests refused" value={count(m.stats.denials ?? 0)} hint={`over a cap, last ${range}`} tone={(m.stats.denials ?? 0) > 0 ? "warn" : undefined} />
                <ChartCard
                  title="Refusals a minute"
                  description="By the cap that refused: tenant or feature"
                  source={meta.source}
                  chart={hasPoints(lines) ? <TimeSeries lines={lines} format={perMinute} label="Budget refusals a minute by scope" /> : <Quiet />}
                  table={<SeriesTable lines={lines} format={perMinute} />}
                />
                <ChartCard
                  title="Refusals by route"
                  description="Route · cap"
                  source={meta.source}
                  chart={bars.length > 0 ? <Bars bars={bars} format={count} tone="warn" label="Budget refusals by route and scope" /> : <Quiet />}
                  table={<BarsTable bars={bars} format={count} labelHeader="Route · cap" valueHeader="Refused" />}
                />
              </div>
            );
          }}
        </DataState>
      </section>
      <div className="mt-6">
        <GapNotice gap="settings-write" compact />
      </div>
    </>
  );
}

function Quiet() {
  return <p className="flex h-32 items-center justify-center rounded-lg bg-tracks text-sm text-muted-foreground">Nothing refused in this window.</p>;
}
