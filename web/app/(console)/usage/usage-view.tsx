"use client";
import Link from "next/link";
import { Bars } from "@/components/charts/bars";
import { ChartCard } from "@/components/charts/chart-card";
import { BarsTable, SeriesTable } from "@/components/charts/tables";
import { TimeSeries } from "@/components/charts/time-series";
import { DataState } from "@/components/console/data-state";
import { PageHeader } from "@/components/console/page-header";
import { RangePicker, useRange } from "@/components/console/range-picker";
import { StatTile } from "@/components/console/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import type { ConfigView } from "@/lib/contracts";
import { count, pricePerM, usd } from "@/lib/format";
import { useConfig, useMetrics } from "@/lib/queries";
import { hasPoints, toBars, toLines } from "@/lib/series";

const perHour = (v: number) => `${usd(v)}/h`;
const perMinute = (v: number) => `${count(v)}/min`;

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
  return (
    <>
      <PageHeader
        title="Usage and costs"
        lead="Tokens in and out, and what they cost on the budget's basis, by model and by route. Per-tenant spend lives in the ledger, not in metrics."
        actions={<RangePicker />}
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
        <DataState
          query={metrics}
          skeleton={
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-24" />
              ))}
            </div>
          }
        >
          {(m, meta) => {
            const spendLines = toLines(m.series.spendPerHourByModel, "model");
            const tokenLines = toLines(m.series.tokensPerMinute, "gen_ai_token_type");
            const spendByModel = toBars(m.breakdowns.spendByModel, ["provider", "model"]);
            const spendByRoute = toBars(m.breakdowns.spendByRoute, ["route"]);
            const tokensByModel = toBars(m.breakdowns.tokensByModel, ["model", "gen_ai_token_type"]);
            return (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StatTile label="Spend" value={usd(m.stats.spendUsd ?? 0)} hint={`on the budget's basis, last ${range}`} />
                  <StatTile label="Input tokens" value={count(m.stats.inputTokens ?? 0)} hint="prompts sent to models" />
                  <StatTile label="Output tokens" value={count(m.stats.outputTokens ?? 0)} hint="answers streamed back" />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <ChartCard
                    title="Spend an hour, by model"
                    description="The rate over the window, in dollars an hour"
                    source={meta.source}
                    chart={hasPoints(spendLines) ? <TimeSeries lines={spendLines} format={perHour} label="Spend an hour by model" /> : <Quiet what="spend" />}
                    table={<SeriesTable lines={spendLines} format={perHour} />}
                  />
                  <ChartCard
                    title="Tokens a minute"
                    description="Input and output"
                    source={meta.source}
                    chart={hasPoints(tokenLines) ? <TimeSeries lines={tokenLines} format={perMinute} label="Tokens a minute, input and output" /> : <Quiet what="tokens" />}
                    table={<SeriesTable lines={tokenLines} format={perMinute} />}
                  />
                  <ChartCard
                    title="Spend by model"
                    source={meta.source}
                    chart={spendByModel.length > 0 ? <Bars bars={spendByModel} format={usd} label="Spend by provider and model" /> : <Quiet what="spend" />}
                    table={<BarsTable bars={spendByModel} format={usd} labelHeader="Provider · model" valueHeader="Spend" />}
                  />
                  <ChartCard
                    title="Spend by route"
                    source={meta.source}
                    chart={spendByRoute.length > 0 ? <Bars bars={spendByRoute} format={usd} label="Spend by route" /> : <Quiet what="spend" />}
                    table={<BarsTable bars={spendByRoute} format={usd} labelHeader="Route" valueHeader="Spend" />}
                  />
                  <ChartCard
                    className="lg:col-span-2"
                    title="Tokens by model"
                    description="Model · input or output"
                    source={meta.source}
                    chart={tokensByModel.length > 0 ? <Bars bars={tokensByModel} format={count} label="Tokens by model and type" /> : <Quiet what="tokens" />}
                    table={<BarsTable bars={tokensByModel} format={count} labelHeader="Model · type" valueHeader="Tokens" />}
                  />
                </div>
              </div>
            );
          }}
        </DataState>
      </section>
    </>
  );
}

function Quiet({ what }: { what: string }) {
  return <p className="flex h-32 items-center justify-center rounded-lg bg-tracks text-sm text-muted-foreground">No {what} in this window.</p>;
}
