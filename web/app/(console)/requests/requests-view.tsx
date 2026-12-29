"use client";
import { rowPaginationFeature, tableFeatures, useTable, createColumnHelper } from "@tanstack/react-table";
import { useQueryStates } from "nuqs";
import { cn } from "cn";
import { Search, X } from "lucide-react";
import { createContext, use, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/console/data-state";
import { Pager } from "@/components/console/data-table";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AttemptRow, OUTCOMES } from "@/lib/contracts";
import { count, microsToUsd, ms, timestamp } from "@/lib/format";
import { shortLabel } from "@/lib/labels";
import { useRequests } from "@/lib/queries";
import { PAGE_SIZES, requestParams, requestQuery } from "@/lib/request-params";

/** The server filters and pages (as the missing endpoint would); the table only lays out one page. */
const features = tableFeatures({ rowPaginationFeature });
const col = createColumnHelper<typeof features, AttemptRow>();
const columns = col.columns([
  col.accessor("startedAt", { header: "Started (local time)", cell: (info) => <span className="whitespace-nowrap tabular-nums">{timestamp(info.getValue())}</span> }),
  col.accessor("outcome", { header: "Outcome", cell: (info) => <Outcome row={info.row.original} /> }),
  col.accessor("requestId", {
    header: "Request",
    cell: (info) => (
      <span className="text-xs">
        <span className="font-mono">
          {info.getValue()} <span className="text-muted-foreground">#{info.row.original.attemptNo}</span>
        </span>
        {/* The Tenant · feature column only fits from 1536 px; below that it rides here. */}
        <span className="block text-muted-foreground 2xl:hidden">
          {info.row.original.tenant} · {info.row.original.feature}
        </span>
      </span>
    ),
  }),
  // One cell, as the phone list writes it (relay → fake · primary), so Cost and Took fit at 1280.
  col.accessor("route", {
    header: "Route → target",
    cell: (info) => (
      <span className="block max-w-64 truncate font-mono text-xs" title={`${info.getValue()} → ${info.row.original.provider} · ${info.row.original.model}`}>
        {info.getValue()} <span className="text-muted-foreground">→ {info.row.original.provider} · </span>
        {info.row.original.model}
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
    // Only where there's room for it beside the rest (≥ 1536 px); the stacked list and search still have it.
    meta: { className: "hidden 2xl:table-cell" },
  }),
  col.accessor((row) => row.inputTokens + row.outputTokens, {
    id: "tokens",
    header: "Tokens in / out",
    cell: (info) => (
      <span className="whitespace-nowrap tabular-nums">
        {count(info.row.original.inputTokens)} / {count(info.row.original.outputTokens)}
      </span>
    ),
    meta: { className: "text-right" },
  }),
  col.accessor("costMicros", { header: "Cost", cell: (info) => <span className="tabular-nums">{microsToUsd(info.getValue())}</span>, meta: { className: "text-right" } }),
  col.accessor((row) => new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime(), {
    id: "duration",
    header: "Took",
    cell: (info) => <span className="tabular-nums">{ms(info.getValue())}</span>,
    meta: { className: "text-right" },
  }),
]);

/** Attempts on this page that a later attempt of the same request carried on from ("request#attempt"). */
const HandedOn = createContext<ReadonlySet<string>>(new Set());

function handedOn(rows: AttemptRow[]): ReadonlySet<string> {
  const last = new Map<string, number>();
  for (const row of rows) last.set(row.requestId, Math.max(last.get(row.requestId) ?? 0, row.attemptNo));
  return new Set(rows.filter((row) => row.attemptNo < (last.get(row.requestId) ?? 0)).map((row) => `${row.requestId}#${row.attemptNo}`));
}

function Outcome({ row }: { row: AttemptRow }) {
  const handed = use(HandedOn).has(`${row.requestId}#${row.attemptNo}`);
  if (row.outcome === "ok") return <Badge variant="outline" className="border-good/40 text-good">answered</Badge>;
  if (row.outcome === "client_closed") return <Badge variant="outline">caller left</Badge>;
  return (
    // "failed", as on Providers, with the reason in plain words; the raw reason is in the tooltip and the search.
    // Violet (the failover colour) only when a later attempt on this page took over; otherwise red, as on Providers.
    <Badge variant="outline" className={handed ? "border-failover/40 bg-failover-tint text-failover" : "border-bad/40 text-bad"} title={row.detail}>
      failed · {shortLabel("reason", row.detail)}
    </Badge>
  );
}

const ANY = "__any";

export function RequestsView() {
  const [params, setParams] = useQueryStates(requestParams, { history: "replace" });
  const [draft, setDraft] = useState(params.q);
  const searchRef = useRef<HTMLInputElement>(null);
  // The search box updates the URL 300 ms after typing stops; filters reset to the first page.
  useEffect(() => {
    if (draft === params.q) return;
    const timer = setTimeout(() => void setParams({ q: draft, page: 0 }), 300);
    return () => clearTimeout(timer);
  }, [draft, params.q, setParams]);

  const request = requestQuery(params);
  const pageSize = request.pageSize;
  const query = useRequests(request);
  const filtered = params.q !== "" || params.route !== null || params.outcome !== null;

  return (
    <>
      <PageHeader title="Request log" lead="Each attempt that started to answer, and each first-token timeout: which model, how it ended, its tokens and cost. A request that failed over mid-answer has two or more attempts." />
      <Panel title="Attempts" description="Newest first" source={query.data?.state === "ok" ? query.data.source : undefined}>
        <DataState query={query}>
          {(page, meta) => (
            <div className="space-y-3">
              {meta.source === "fixture" ? (
                <p role="note" className="text-xs text-muted-foreground">
                  {meta.note}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter attempts">
                <InputGroup className="w-full sm:max-w-64">
                  <InputGroupAddon>
                    <Search aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput ref={searchRef} type="search" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Request id, tenant, model…" aria-label="Search attempts" />
                </InputGroup>
                <Select value={params.route ?? ANY} onValueChange={(value) => void setParams({ route: value === ANY ? null : value, page: 0 })}>
                  <SelectTrigger className="w-full min-[25rem]:w-[calc(50%-0.25rem)] sm:w-40" aria-label="Route">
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
                  <SelectTrigger className="w-full min-[25rem]:w-[calc(50%-0.25rem)] sm:w-40" aria-label="Outcome">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ANY}>Every outcome</SelectItem>
                    <SelectItem value="ok">Answered</SelectItem>
                    <SelectItem value="broken">Failed</SelectItem>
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
                      // The button disappears with the filters; keep keyboard focus in the filter bar.
                      searchRef.current?.focus();
                    }}
                  >
                    <X aria-hidden="true" /> Clear filters
                  </Button>
                ) : null}
                <p className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
                  {count(page.total)} {page.total === 1 ? "attempt" : "attempts"}
                </p>
              </div>
              <HandedOnRows rows={page.rows}>
                <AttemptList rows={page.rows} />
                <AttemptTable rows={page.rows} total={page.total} />
              </HandedOnRows>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Select value={String(pageSize)} onValueChange={(value) => void setParams({ size: Number(value), page: 0 })}>
                  <SelectTrigger size="sm" className="w-32" aria-label="Rows per page">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAGE_SIZES.map((n) => (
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
              {/* Synthetic rows stand in for an endpoint the gateway doesn't have: say so under them, as Keys does. */}
              {meta.source === "fixture" ? <GapNotice gap="request-log" compact /> : null}
            </div>
          )}
        </DataState>
      </Panel>
    </>
  );
}

function HandedOnRows({ rows, children }: { rows: AttemptRow[]; children: ReactNode }) {
  const value = useMemo(() => handedOn(rows), [rows]);
  return <HandedOn value={value}>{children}</HandedOn>;
}

const metaClass = (meta: unknown) => (meta as { className?: string } | undefined)?.className;

/** Wide screens (≥ 1280 px): the full table. It fits beside the sidebar without scrolling sideways. */
function AttemptTable({ rows, total }: { rows: AttemptRow[]; total: number }) {
  const table = useTable({ features, columns, data: rows, manualPagination: true, rowCount: total });
  return (
    <div className="hidden overflow-hidden rounded-lg border xl:block">
      <Table aria-label="Attempts">
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => (
                <TableHead key={header.id} className={cn("whitespace-nowrap", metaClass(header.column.columnDef.meta))}>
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
                  <TableCell key={cell.id} className={metaClass(cell.column.columnDef.meta)}>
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

/** Phones and tablets (under 1280 px): one stacked row per attempt, how it ended first, instead of a table to scroll sideways. */
function AttemptList({ rows }: { rows: AttemptRow[] }) {
  if (rows.length === 0) return <p className="rounded-lg border py-8 text-center text-sm text-muted-foreground xl:hidden">No attempts match these filters.</p>;
  return (
    <ul aria-label="Attempts" className="divide-y rounded-lg border xl:hidden">
      {rows.map((row) => (
        <li key={`${row.requestId}-${row.attemptNo}`} className="space-y-1.5 px-3 py-2.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <Outcome row={row} />
            <span className="text-xs text-muted-foreground tabular-nums">{timestamp(row.startedAt)}</span>
          </div>
          {/* Wraps instead of truncating: on a phone this line is the only place the target is shown. */}
          <p className="font-mono text-xs [overflow-wrap:anywhere]">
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
            <span>took {ms(new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime())}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
