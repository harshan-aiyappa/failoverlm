"use client";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { DataState } from "@/components/console/data-state";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Badge } from "@/components/ui/badge";
import type { ConfigView } from "@/lib/contracts";
import { pricePerM } from "@/lib/format";
import { useConfig } from "@/lib/queries";

export interface ModelRow {
  id: string;
  provider: string;
  model: string;
  local: boolean;
  /** "relay #1" style: which routes use it, and where in their order. */
  uses: string[];
  inputPrice: number | null;
  outputPrice: number | null;
  priceId: string | null;
}

/** Every provider/model pair any route can send to, with its price from the config. */
export function modelRows(config: ConfigView): ModelRow[] {
  const rows = new Map<string, ModelRow>();
  const prices = new Map(config.prices.map((p) => [p.target, p]));
  const local = new Map(config.providers.map((p) => [p.name, p.local]));
  for (const route of config.routes) {
    route.targets.forEach((target, index) => {
      const id = `${target.provider}/${target.model}`;
      const price = prices.get(id);
      const row = rows.get(id) ?? {
        id,
        provider: target.provider,
        model: target.model,
        local: local.get(target.provider) ?? false,
        uses: [],
        inputPrice: price?.inputMicrosPerMTok ?? null,
        outputPrice: price?.outputMicrosPerMTok ?? null,
        priceId: price?.priceId ?? null,
      };
      row.uses.push(`${route.name} #${index + 1}`);
      rows.set(id, row);
    });
  }
  return [...rows.values()];
}

const col = columnsFor<ModelRow>();
const columns = [
  col.accessor("model", {
    header: "Model",
    cell: (info) => (
      <>
        <span className="font-mono text-[13px]">{info.getValue()}</span>
        {/* On a phone the provider and routes ride under the name, so the prices (the page's question) fit on screen. */}
        <span className="block text-xs whitespace-normal text-muted-foreground sm:hidden">
          {info.row.original.provider} · {info.row.original.uses.join(", ")}
        </span>
      </>
    ),
  }),
  col.accessor("provider", { header: "Provider", meta: { visibility: "hidden sm:table-cell" } }),
  col.accessor("local", {
    header: "Runs",
    cell: (info) => <Badge variant="secondary">{info.getValue() ? "on this machine" : "hosted"}</Badge>,
    enableGlobalFilter: false,
    // Providers says where each runs; on a phone the prices, the page's question, come first.
    meta: { visibility: "hidden sm:table-cell" },
  }),
  col.accessor((row) => row.uses.join(", "), {
    id: "uses",
    header: "Routes (position)",
    cell: (info) => <span className="text-muted-foreground">{info.getValue()}</span>,
    meta: { visibility: "hidden sm:table-cell" },
  }),
  // On a phone one column holds both prices, so the page's question fits on screen with the model's name.
  col.accessor("inputPrice", {
    id: "prices",
    header: "In / out per M",
    cell: (info) => {
      const { inputPrice, outputPrice } = info.row.original;
      if (inputPrice === null || outputPrice === null) return <span className="text-muted-foreground">not priced</span>;
      return `${pricePerM(inputPrice).replace(" / M", "")} / ${pricePerM(outputPrice).replace(" / M", "")}`;
    },
    meta: { className: "tabular-nums whitespace-nowrap", visibility: "sm:hidden" },
    enableGlobalFilter: false,
    enableSorting: false,
  }),
  col.accessor("inputPrice", {
    header: "Input",
    cell: (info) => (info.getValue() === null ? <span className="text-muted-foreground">not priced</span> : pricePerM(info.getValue() as number)),
    meta: { className: "tabular-nums whitespace-nowrap", visibility: "hidden sm:table-cell" },
    enableGlobalFilter: false,
  }),
  col.accessor("outputPrice", {
    header: "Output",
    cell: (info) => (info.getValue() === null ? <span className="text-muted-foreground">not priced</span> : pricePerM(info.getValue() as number)),
    meta: { className: "tabular-nums whitespace-nowrap", visibility: "hidden sm:table-cell" },
    enableGlobalFilter: false,
  }),
];

/**
 * A caller sends a route's name as `model`, never a target's: someone looking for the `model` string
 * finds the route names here first, from the config.
 */
export function modelsLead(routes: string[] | null): string {
  const names = routes === null || routes.length === 0 ? "" : ` (${routes.join(", ")})`;
  return `Callers put a route name in the request's model field${names}. These are the targets those routes send to, where each runs, and its price per million tokens.`;
}

export function ModelsView() {
  const config = useConfig();
  return (
    <>
      <PageHeader title="Models" lead={modelsLead(config.data?.state === "ok" ? config.data.data.routes.map((route) => route.name) : null)} />
      <div className="space-y-4">
        <Panel title="Models in the config" source={config.data?.state === "ok" ? "config" : undefined}>
          <DataState query={config}>
            {(c) => (
              <div className="space-y-3">
                <DataTable
                  columns={columns}
                  data={modelRows(c)}
                  label="Models"
                  noun={["model", "models"]}
                  searchLabel="Search models"
                  initialSort={[{ id: "model", desc: false }]}
                  empty="No route in the config sends to a model."
                />
                {c.money?.shadowPrice ? (
                  <p className="text-xs text-muted-foreground">
                    Budgets count every model at the shadow price <span className="font-mono">{c.money.shadowPrice.id}</span> ({pricePerM(c.money.shadowPrice.inputMicrosPerMTok)} in,{" "}
                    {pricePerM(c.money.shadowPrice.outputMicrosPerMTok)} out) while the basis is <span className="font-mono">{c.money.budgetBasis}</span>, so free models still use up a budget.
                  </p>
                ) : null}
              </div>
            )}
          </DataState>
        </Panel>
        <GapNotice gap="models-endpoint" compact />
      </div>
    </>
  );
}
