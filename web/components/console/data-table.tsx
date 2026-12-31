"use client";
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { cn } from "cn";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * Tables where the whole data set is already in the browser (routes, models, keys): search, sort
 * and page here. Feature registration is module-level and stable, as TanStack Table v9 asks.
 */
export const clientFeatures = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: { includesString: filterFn_includesString },
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic, text: sortFn_text, datetime: sortFn_datetime },
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
});
export type ClientFeatures = typeof clientFeatures;

export function columnsFor<Row extends object>() {
  return createColumnHelper<ClientFeatures, Row>();
}

export interface DataTableProps<Row extends object> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- column value types differ per column
  columns: ColumnDef<ClientFeatures, Row, any>[];
  data: Row[];
  /** Accessible name of the table. */
  label: string;
  searchLabel?: string;
  initialSort?: SortingState;
  pageSize?: number;
  empty?: ReactNode;
  toolbar?: ReactNode;
  /** What one row is, for the counter: ["key", "keys"] reads "4 keys", not "4 rows". */
  noun?: [one: string, many: string];
  /**
   * Below sm, one stacked item per row instead of a table to scroll sideways: the same rows, search,
   * sort and pages, laid out so the columns a phone would cut off (and any action) stay in view.
   */
  stacked?: (row: Row) => ReactNode;
}

export function DataTable<Row extends object>({ columns, data, label, searchLabel = "Search", initialSort = [], pageSize = 10, empty, toolbar, noun = ["row", "rows"], stacked }: DataTableProps<Row>) {
  const [globalFilter, setGlobalFilter] = useState("");
  const [sorting, setSorting] = useState<SortingState>(initialSort);
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize });
  const table = useTable({
    features: clientFeatures,
    columns,
    data,
    globalFilterFn: "includesString",
    state: { globalFilter, sorting, pagination },
    onGlobalFilterChange: (value) => {
      setGlobalFilter(typeof value === "function" ? value(globalFilter) : value);
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
  });
  const rows = table.getRowModel().rows;
  const filteredCount = table.getFilteredRowModel().rows.length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-full sm:max-w-72">
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={globalFilter}
            onChange={(event) => table.setGlobalFilter(event.target.value)}
            placeholder={searchLabel}
            aria-label={`${searchLabel} in ${label}`}
          />
        </InputGroup>
        {toolbar}
        <p className="ml-auto text-xs text-muted-foreground" aria-live="polite">
          {filteredCount === data.length ? `${data.length} ${data.length === 1 ? noun[0] : noun[1]}` : `${filteredCount} of ${data.length} ${data.length === 1 ? noun[0] : noun[1]}`}
        </p>
      </div>
      {stacked ? (
        rows.length === 0 ? (
          <p className="rounded-lg border py-8 text-center text-sm text-muted-foreground sm:hidden">{globalFilter ? `Nothing matches “${globalFilter}”.` : (empty ?? "No rows.")}</p>
        ) : (
          <ul aria-label={label} className="divide-y rounded-lg border sm:hidden">
            {rows.map((row) => (
              <li key={row.id} className="px-3 py-2.5 text-sm">
                {stacked(row.original)}
              </li>
            ))}
          </ul>
        )
      ) : null}
      <div className={cn("overflow-hidden rounded-lg border", stacked && "hidden sm:block")}>
        <Table aria-label={label}>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn("whitespace-nowrap", (header.column.columnDef.meta as ColumnMeta | undefined)?.visibility)}
                    >
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type="button"
                          data-slot="sort-button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <table.FlexRender header={header} />
                          {sorted === "asc" ? <ArrowUp aria-hidden="true" className="size-3" /> : sorted === "desc" ? <ArrowDown aria-hidden="true" className="size-3" /> : <ArrowUpDown aria-hidden="true" className="size-3 opacity-40" />}
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                  {globalFilter ? `Nothing matches “${globalFilter}”.` : (empty ?? "No rows.")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn("align-top", (cell.column.columnDef.meta as ColumnMeta | undefined)?.className, (cell.column.columnDef.meta as ColumnMeta | undefined)?.visibility)}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {table.getPageCount() > 1 ? (
        <Pager
          page={pagination.pageIndex}
          pages={table.getPageCount()}
          onPrevious={() => table.previousPage()}
          onNext={() => table.nextPage()}
          canPrevious={table.getCanPreviousPage()}
          canNext={table.getCanNextPage()}
        />
      ) : null}
    </div>
  );
}

/**
 * A column's extras. `className` styles its cells; `visibility` applies to its header and cells alike,
 * for a column a phone can do without (for example "hidden sm:table-cell").
 */
interface ColumnMeta {
  className?: string;
  visibility?: string;
}

const PAGER_OFF = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

export function Pager({ page, pages, onPrevious, onNext, canPrevious, canNext }: { page: number; pages: number; onPrevious: () => void; onNext: () => void; canPrevious: boolean; canNext: boolean }) {
  return (
    <nav aria-label="Pages" className="flex items-center justify-end gap-2">
      {/* A status, so a screen reader hears the new page after Next or Previous. */}
      <p role="status" className="text-xs text-muted-foreground tabular-nums">
        Page {page + 1} of {Math.max(1, pages)}
      </p>
      {/* aria-disabled, not disabled: on the last page a disabled Next would drop keyboard focus to the page. */}
      <Button variant="outline" size="icon-sm" onClick={() => canPrevious && onPrevious()} aria-disabled={!canPrevious || undefined} className={PAGER_OFF} aria-label="Previous page">
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Button variant="outline" size="icon-sm" onClick={() => canNext && onNext()} aria-disabled={!canNext || undefined} className={PAGER_OFF} aria-label="Next page">
        <ChevronRight aria-hidden="true" />
      </Button>
    </nav>
  );
}
