"use client";
import { rowPaginationFeature, tableFeatures, useTable, createColumnHelper } from "@tanstack/react-table";
import { parseAsInteger, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { DataState } from "@/components/console/data-state";
import { Pager } from "@/components/console/data-table";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OUTCOMES, type AttemptRow } from "@/lib/contracts";
import { count, microsToUsd, ms, timestamp } from "@/lib/format";
import { useRequests } from "@/lib/queries";

/** The server filters and pages (as the missing endpoint would); the table only lays out one page. */
const features = tableFeatures({ rowPaginationFeature });
const col = createColumnHelper<typeof features, AttemptRow>();
const columns = col.columns([
  col.accessor("startedAt", { header: "Started", cell: (info) => <span className="whitespace-nowrap tabular-nums">{timestamp(info.getValue())}</span> }),
  col.accessor("outcome", { header: "Outcome", cell: (info) => <Outcome row={info.row.original} /> }),
  col.accessor("requestId", {
    header: "Request",
    cell: (info) => (
      <span className="font-mono text-xs">
        {info.getValue()} <span className="text-muted-foreground">#{info.row.original.attemptNo}</span>
      </span>
    ),
  }),
  col.accessor("route", { header: "Route", cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span> }),
  col.accessor("model", {
    header: "Provider · model",
    cell: (info) => (
      <span className="block max-w-56 truncate text-xs" title={`${info.row.original.provider} · ${info.getValue()}`}>
        <span className="text-muted-foreground">{info.row.original.provider} · </span>
        <span className="font-mono">{info.getValue()}</span>
      </span>
    ),
  }),
  col.accessor("tenant", {
    header: "Tenant · feature",
    cell: (info) => (
      <span className="text-xs">
        {info.getValue()} <span className="text-muted-foreground">· {info.row.original.feature}</span>
      </span>
    ),
  }),
  col.accessor((row) => row.inputTokens + row.outputTokens, {
    id: "tokens",
    header: "Tokens in / out",
    cell: (info) => (
      <span className="whitespace-nowrap tabular-nums">
        {count(info.row.original.inputTokens)} / {count(info.row.original.outputTokens)}
      </span>
    ),
  }),
  col.accessor("costMicros", { header: "Cost", cell: (info) => <span className="tabular-nums">{microsToUsd(info.getValue())}</span> }),
  col.accessor((row) => new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime(), {
    id: "duration",
    header: "Took",
    cell: (info) => <span className="tabular-nums">{ms(info.getValue())}</span>,
  }),
]);

function Outcome({ row }: { row: AttemptRow }) {
  if (row.outcome === "ok") return <Badge variant="outline" className="border-good/40 text-good">answered</Badge>;
  if (row.outcome === "client_closed") return <Badge variant="outline">caller left</Badge>;
  return (
    <Badge variant="outline" className="border-failover/40 bg-failover-tint text-failover" title={row.detail}>
      broke · {row.detail}
    </Badge>
  );
}

const ANY = "__any";

export function RequestsView() {
  const [params, setParams] = useQueryStates(
    {
      q: parseAsString.withDefault(""),
      route: parseAsString,
      outcome: parseAsStringLiteral(OUTCOMES),
      page: parseAsInteger.withDefault(0),
      size: parseAsInteger.withDefault(25),
    },
    { history: "replace" },
  );
  const [draft, setDraft] = useState(params.q);
  // The search box updates the URL 300 ms after typing stops; filters reset to the first page.
  useEffect(() => {
    if (draft === params.q) return;
    const timer = setTimeout(() => void setParams({ q: draft, page: 0 }), 300);
    return () => clearTimeout(timer);
  }, [draft, params.q, setParams]);

  const pageSize = [10, 25, 50, 100].includes(params.size) ? params.size : 25;
  const query = useRequests({ q: params.q, route: params.route, outcome: params.outcome, page: params.page, pageSize });
  const filtered = params.q !== "" || params.route !== null || params.outcome !== null;

  return (
    <>
      <PageHeader title="Request logs" lead="Every attempt the gateway made: which model, how it ended, its tokens and cost. A request that failed over has two or more attempts." />
      <Panel title="Attempts" description="Newest first" source={query.data?.state === "ok" ? query.data.source : undefined}>
        <DataState query={query}>
          {(page, meta) => (
            <div className="space-y-3">
              {meta.source === "fixture" ? (
                <p role="note" className="rounded-md border border-warn/40 bg-warn-tint px-3 py-2 text-xs text-warn">
                  {meta.note}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter attempts">
                <InputGroup className="w-full sm:max-w-64">
                  <InputGroupAddon>
                    <Search aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput type="search" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Request id, tenant, model…" aria-label="Search attempts" />
                </InputGroup>
                <Select value={params.route ?? ANY} onValueChange={(value) => void setParams({ route: value === ANY ? null : value, page: 0 })}>
                  <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-40" aria-label="Route">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ANY}>Every route</SelectItem>
                    {page.routes.map((route) => (
                      <SelectItem key={route} value={route}>
                        {route}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={params.outcome ?? ANY} onValueChange={(value) => void setParams({ outcome: value === ANY ? null : (value as (typeof OUTCOMES)[number]), page: 0 })}>
                  <SelectTrigger className="w-[calc(50%-0.25rem)] sm:w-40" aria-label="Outcome">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ANY}>Every outcome</SelectItem>
                    <SelectItem value="ok">Answered</SelectItem>
                    <SelectItem value="broken">Broke</SelectItem>
                    <SelectItem value="client_closed">Caller left</SelectItem>
                  </SelectContent>
                </Select>
                {filtered ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setDraft("");
                      void setParams({ q: "", route: null, outcome: null, page: 0 });
                    }}
                  >
                    <X aria-hidden="true" /> Clear filters
                  </Button>
                ) : null}
                <p className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
                  {count(page.total)} {page.total === 1 ? "attempt" : "attempts"}
                </p>
              </div>
              <AttemptList rows={page.rows} />
              <AttemptTable rows={page.rows} total={page.total} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Select value={String(pageSize)} onValueChange={(value) => void setParams({ size: Number(value), page: 0 })}>
                  <SelectTrigger size="sm" className="w-32" aria-label="Rows per page">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[10, 25, 50, 100].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n} a page
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Pager
                  page={page.page}
                  pages={Math.ceil(page.total / page.pageSize)}
                  onPrevious={() => void setParams({ page: Math.max(0, params.page - 1) })}
                  onNext={() => void setParams({ page: params.page + 1 })}
                  canPrevious={page.page > 0}
                  canNext={(page.page + 1) * page.pageSize < page.total}
                />
              </div>
            </div>
          )}
        </DataState>
      </Panel>
    </>
  );
}

function AttemptTable({ rows, total }: { rows: AttemptRow[]; total: number }) {
  const table = useTable({ features, columns, data: rows, manualPagination: true, rowCount: total });
  return (
    <div className="hidden overflow-x-auto rounded-lg border sm:block">
      <Table aria-label="Attempts">
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => (
                <TableHead key={header.id} className="whitespace-nowrap">
                  {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                No attempts match these filters.
              </TableCell>
            </TableRow>
          ) : (
            table.getRowModel().rows.map((row) => (
              <TableRow key={row.id}>
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/** Small screens: one stacked row per attempt, how it ended first, instead of a table to scroll sideways. */
function AttemptList({ rows }: { rows: AttemptRow[] }) {
  if (rows.length === 0) return <p className="rounded-lg border py-8 text-center text-sm text-muted-foreground sm:hidden">No attempts match these filters.</p>;
  return (
    <ul aria-label="Attempts" className="divide-y rounded-lg border sm:hidden">
      {rows.map((row) => (
        <li key={`${row.requestId}-${row.attemptNo}`} className="space-y-1.5 px-3 py-2.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <Outcome row={row} />
            <span className="text-xs text-muted-foreground tabular-nums">{timestamp(row.startedAt)}</span>
          </div>
          <p className="truncate font-mono text-xs">
            {row.route} <span className="text-muted-foreground">→ {row.provider} · {row.model}</span>
          </p>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
            <span className="font-mono">
              {row.requestId} #{row.attemptNo}
            </span>
            <span>
              {row.tenant} · {row.feature}
            </span>
            <span>
              {count(row.inputTokens)} / {count(row.outputTokens)} tokens
            </span>
            <span>{microsToUsd(row.costMicros)}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
