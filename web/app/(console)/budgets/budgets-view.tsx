"use client";
import { Bars } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { CopyCommand } from "@/components/console/copy-command";
import { ConfigCaveat } from "@/components/console/config-caveat";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Freshness } from "@/components/console/freshness";
import { RangePicker, useRange, windowWords } from "@/components/console/range-picker";
import { StatTile } from "@/components/console/stat-tile";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import type { ConfigView, Metrics, Range } from "@/lib/contracts";
import { count, microsToUsd, perMinute, pricePerM, usd, usdDigits } from "@/lib/format";
import { listKeysCommand } from "@/lib/key-command";
import { useConfig, useMetrics } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";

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
    // One precision for the whole column, the finest any cap needs.
    cell: (info) => microsToUsd(info.getValue(), capDigits(info.table.options.data)),
    meta: { className: "tabular-nums whitespace-nowrap" },
    enableGlobalFilter: false,
  }),
];

/** Decimals that show every cap in the column. */
export function capDigits(rows: readonly CapRow[]): number {
  return Math.max(2, ...rows.map((row) => usdDigits(row.dailyMicros / 1_000_000)));
}

/** The smallest cap in the config, in micro-USD; null with no caps. */
export function smallestCap(money: ConfigView["money"]): number | null {
  const caps = capRows(money).map((row) => row.dailyMicros);
  return caps.length === 0 ? null : Math.min(...caps);
}

/** The today tile's hint. Total spend below the smallest cap is a true bound: no tenant or feature is over. */
export function spentTodayHint(spentUsd: number | null | undefined, smallestCapMicros: number | null): string {
  const base = "All tenants together, settled spend only. Per-tenant balance needs the budget-balance endpoint.";
  if (spentUsd === null || spentUsd === undefined || smallestCapMicros === null) return base;
  return spentUsd * 1_000_000 < smallestCapMicros ? `Below every cap. ${base}` : base;
}

export function BudgetsView() {
  const [range] = useRange();
  const config = useConfig();
  const metrics = useMetrics("budgets", range);
  return (
    <>
      <PageHeader
        title="Budgets and limits"
        lead="Daily spend caps per tenant and per feature, from the config. A request that would go over is refused before any model is called; the counters reset at midnight UTC."
        actions={
          <>
            <Freshness data={metrics.data} />
            <RangePicker />
          </>
        }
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
                  <ConfigCaveat modifiedAt={c.modifiedAt} />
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
                    <DataTable columns={columns} data={capRows(c.money)} label="Budget caps" noun={["cap", "caps"]} searchLabel="Search tenants and features" pageSize={10} />
                  )}
                </div>
              )
            }
          </DataState>
        </Panel>
        <div className="space-y-4">
          <GapNotice gap="budget-balance" />
          <Panel title="Rate limits" description="Requests a minute, per key">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Each tenant key can carry its own limit (<span className="font-mono">--rate</span> when it&apos;s made); a request over it gets a 429 with
                Retry-After. The gateway has no endpoint that lists keys yet, so the console can&apos;t show them. To see every key&apos;s limit, run this in
                the gateway&apos;s folder:
              </p>
              <CopyCommand command={listKeysCommand()} label="Command to list keys and their limits" />
            </div>
          </Panel>
        </div>
      </div>
      <section aria-labelledby="refusals" className="mt-6">
        <h2 id="refusals" className="mb-3 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
          Spend today, and refusals in the window
        </h2>
        <DataState query={metrics} skeleton={<Refusals range={range} />}>
          {(m, meta) => <Refusals range={range} m={m} meta={meta} smallestCapMicros={config.data?.state === "ok" ? smallestCap(config.data.data.money) : null} />}
        </DataState>
      </section>
      <div className="mt-6">
        <GapNotice gap="settings-write" compact />
      </div>
    </>
  );
}

const DENIAL_LABELS = ["route", "scope"];

/**
 * The window's budget refusals; without `m` (still loading) the same tile and cards with placeholders.
 * The tile counts refused requests (402s). The charts count skipped attempts, the only count that names
 * the cap: a refused request skips every target on its route, so it appears once per target there.
 */
function Refusals({ range, m, meta, smallestCapMicros = null }: { range: Range; m?: Metrics; meta?: OkMeta; smallestCapMicros?: number | null }) {
  const lines = useLines(m?.series.denialsPerMinute, "scope");
  const bars = useBars(m?.breakdowns.denials, DENIAL_LABELS);
  const source = meta?.source ?? "pending";
  const refused = m?.stats.refused ?? 0;
  const denials = m?.stats.denials ?? 0;
  const spentToday = m?.stats.spentTodayUsd;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="grid content-start gap-4 sm:grid-cols-2 lg:grid-cols-1">
        <StatTile
          label="Requests refused"
          value={m ? count(refused) : null}
          hint={m && denials > 0 ? `over a cap, ${windowWords(range)} · ${count(denials)} attempts skipped` : `over a cap, ${windowWords(range)}`}
          tone={refused > 0 ? "warn" : undefined}
        />
        {/* Budgets run on UTC days, not on the picked window: this one tile ignores the range. */}
        <StatTile
          label="Spent today (UTC), all tenants"
          value={m ? (spentToday === null || spentToday === undefined ? "—" : usd(spentToday)) : null}
          hint={spentTodayHint(spentToday, smallestCapMicros)}
        />
      </div>
      <ChartCard
        level={3}
        title="Attempts skipped a minute"
        description="By the cap that refused: tenant or feature. A refused request skips each target on its route"
        source={source}
        chart={m === undefined ? <PlotLoading height={PLOT} /> : hasPoints(lines) ? <TimeSeries lines={lines} format={perMinute} height={PLOT} label="Attempts skipped for budget a minute, by cap" /> : <Quiet />}
        table={<SeriesTable lines={lines} format={perMinute} />}
      />
      <ChartCard
        level={3}
        title="Attempts skipped, by route"
        description="Route · cap"
        source={source}
        chart={m === undefined ? <PlotLoading height={PLOT} /> : bars.length > 0 ? <Bars bars={bars} format={count} tone="warn" label="Attempts skipped for budget, by route and cap" /> : <Quiet />}
        table={<BarsTable bars={bars} format={count} labelHeader="Route · cap" valueHeader="Skipped" />}
      />
    </div>
  );
}

/** Refusals are rare, so these plots are compact: loading, empty and drawn all take this height. */
const PLOT = 128;

function Quiet() {
  return <EmptyPlot height={PLOT}>Nothing refused in this window.</EmptyPlot>;
}
