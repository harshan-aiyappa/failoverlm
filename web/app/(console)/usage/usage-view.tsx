"use client";
import Link from "next/link";
import { useMemo, type ReactNode } from "react";
import { Bars, barsHeight, type Bar } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState, type OkMeta } from "@/components/console/data-state";
import { EmptyPlot, PlotLoading } from "@/components/console/empty-plot";
import { PageHeader } from "@/components/console/page-header";
import { Freshness } from "@/components/console/freshness";
import { RangePicker, useRange, windowWords } from "@/components/console/range-picker";
import { StatTile } from "@/components/console/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import type { ConfigView, Metrics, Range } from "@/lib/contracts";
import { count, perMinute, pricePerM, usd } from "@/lib/format";
import { spendBasis, TOKEN_TYPES } from "@/lib/labels";
import { useColorOrder, useConfig, useMetrics } from "@/lib/queries";
import { hasPoints } from "@/lib/series";
import { useBars, useLines } from "@/lib/use-series";

const perHour = (v: number) => `${usd(v)}/h`;

/** What the spend numbers mean: the gateway counts spend on the budget's basis, not as an invoice. */
export function basisNote(money: ConfigView["money"]): string {
  if (money === null) return "The config has no money section, so the gateway prices nothing and these spend numbers stay at zero.";
  if (money.budgetBasis === "shadow" && money.shadowPrice !== null) {
    return `Spend here is on the shadow basis: every model is priced at ${pricePerM(money.shadowPrice.inputMicrosPerMTok)} in and ${pricePerM(money.shadowPrice.outputMicrosPerMTok)} out (price "${money.shadowPrice.id}"), so a budget means the same whichever model answered. It is not what a provider will bill.`;
  }
  return "Spend here is on the cost basis: each model's own price from the config, times the tokens it used. It is the gateway's estimate, not a provider's invoice.";
}

export function UsageView() {
  const [range] = useRange();
  const metrics = useMetrics("usage", range);
  const config = useConfig();
  const basis = config.data?.state === "ok" ? config.data.data.money?.budgetBasis : undefined;
  return (
    <>
      <PageHeader
        title="Usage and costs"
        lead="Tokens in and out, and what they cost on the budget's basis, by model and by route. Per-tenant spend lives in the ledger, not in metrics."
        actions={
          <>
            <Freshness data={metrics.data} />
            <RangePicker />
          </>
        }
      />
      <DataState query={config} skeleton={<Skeleton className="h-16" />}>
        {(c) => (
          <p role="note" className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
            {basisNote(c.money)}{" "}
            <Link href="/models" className="text-foreground underline underline-offset-4 hover:text-primary">
              Prices by model
            </Link>
          </p>
        )}
      </DataState>
      <section aria-labelledby="usage-window" className="mt-6">
        <h2 id="usage-window" className="sr-only">Usage in the window</h2>
        <DataState query={metrics} skeleton={<Window range={range} basis={basis} />}>
          {(m, meta) => <Window range={range} m={m} meta={meta} basis={basis} />}
        </DataState>
      </section>
    </>
  );
}

const BY_MODEL = { colorBy: "model" };
const SPEND_MODEL_LABELS = ["provider", "model"];
const ROUTE_LABELS = ["route"];
const TOKEN_MODEL_LABELS = ["model", "gen_ai_token_type"];

/** The window's spend and tokens; without `m` (still loading) the same tiles and cards with placeholders. */
function Window({ range, m, meta, basis }: { range: Range; m?: Metrics; meta?: OkMeta; basis?: string }) {
  const { models } = useColorOrder();
  const spendLines = useLines(m?.series.spendPerHourByModel, "model", undefined, models);
  const tokenLines = useLines(m?.series.tokensPerMinute, "gen_ai_token_type", undefined, TOKEN_TYPES);
  // Bars by model take the model's colour. Route bars stay neutral: here, a route's colour would repeat a model's.
  const spendByModel = useBars(m?.breakdowns.spendByModel, SPEND_MODEL_LABELS, BY_MODEL);
  const spendByRoute = useBars(m?.breakdowns.spendByRoute, ROUTE_LABELS);
  const tokensByModel = useBars(m?.breakdowns.tokensByModel, TOKEN_MODEL_LABELS, BY_MODEL);
  // Input and output take the colours after the models', so blue can't mean "primary" in one chart and "input" in the next.
  const tokenColors = useMemo(() => (models === undefined ? undefined : [...models, ...TOKEN_TYPES]), [models]);
  const source = meta?.source ?? "pending";
  const bars = (list: Bar[], chart: ReactNode, what: string, expect: number) =>
    m === undefined ? <PlotLoading height={barsHeight(expect)} /> : list.length > 0 ? chart : <Quiet what={what} height={barsHeight(expect)} />;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Spend" value={m ? usd(m.stats.spendUsd ?? 0) : null} hint={`${spendBasis(basis)}, ${windowWords(range)}`} />
        <StatTile label="Input tokens" value={m ? count(m.stats.inputTokens ?? 0) : null} hint="prompts sent to models" />
        <StatTile label="Output tokens" value={m ? count(m.stats.outputTokens ?? 0) : null} hint="answers streamed back" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          level={3}
          title="Spend an hour, by model"
          description="The rate over the window, in dollars an hour"
          source={source}
          chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(spendLines) ? <TimeSeries lines={spendLines} format={perHour} colorKeys={models} label="Spend an hour by model" /> : <Quiet what="spend" height={240} />}
          table={<SeriesTable lines={spendLines} format={perHour} />}
        />
        <ChartCard
          level={3}
          title="Tokens a minute"
          description="Input and output"
          source={source}
          chart={m === undefined ? <PlotLoading height={240} /> : hasPoints(tokenLines) ? <TimeSeries lines={tokenLines} format={perMinute} colorKeys={tokenColors} label="Tokens a minute, input and output" /> : <Quiet what="tokens" height={240} />}
          table={<SeriesTable lines={tokenLines} format={perMinute} />}
        />
        <ChartCard
          level={3}
          title="Spend by model"
          source={source}
          chart={bars(spendByModel, <Bars bars={spendByModel} format={usd} colorKeys={models} label="Spend by provider and model" />, "spend", 3)}
          table={<BarsTable bars={spendByModel} format={usd} labelHeader="Provider · model" valueHeader="Spend" />}
        />
        <ChartCard
          level={3}
          title="Spend by route"
          source={source}
          chart={bars(spendByRoute, <Bars bars={spendByRoute} format={usd} label="Spend by route" />, "spend", 2)}
          table={<BarsTable bars={spendByRoute} format={usd} labelHeader="Route" valueHeader="Spend" />}
        />
        <ChartCard
          level={3}
          className="lg:col-span-2"
          title="Tokens by model"
          description="Model · input or output"
          source={source}
          chart={bars(tokensByModel, <Bars bars={tokensByModel} format={count} colorKeys={models} label="Tokens by model and type" />, "tokens", 6)}
          table={<BarsTable bars={tokensByModel} format={count} labelHeader="Model · type" valueHeader="Tokens" />}
        />
      </div>
    </div>
  );
}

function Quiet({ what, height }: { what: string; height: number }) {
  return <EmptyPlot height={height}>No {what} in this window.</EmptyPlot>;
}
