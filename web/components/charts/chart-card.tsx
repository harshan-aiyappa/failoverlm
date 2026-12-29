"use client";
import { ChartLine, Table2 } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Source } from "@/lib/contracts";
import { Panel } from "@/components/console/panel";
import { useScrollable } from "@/lib/use-scrollable";

/**
 * Every chart has a table view: the values are never locked behind hover or colour. An `aside` (a
 * summary of the same numbers) sits beside the chart once the card is wide enough, above it before
 * that, and stays put when the chart switches to its table.
 */
export function ChartCard({
  title,
  description,
  source,
  chart,
  table,
  aside,
  className,
  level,
  align = "bottom",
}: {
  title: string;
  /** The title's heading level; see Panel. */
  level?: 2 | 3;
  description?: ReactNode;
  /** "pending" while the numbers load: the card keeps its shape and the switch waits. */
  source?: Source | "pending";
  chart: ReactNode;
  table: ReactNode;
  aside?: ReactNode;
  className?: string;
  /** "bottom" lines plots up side by side; "top" suits a bar chart, whose height follows its bar count. */
  align?: "bottom" | "top";
}) {
  const pending = source === "pending";
  const [view, setView] = useState<"chart" | "table">("chart");
  const [tableRef, tableScrolls] = useScrollable<HTMLDivElement>();
  const body =
    view === "chart" || pending ? (
      chart
    ) : (
      <div
        ref={tableRef}
        className="no-scrollbar max-h-80 overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        {...(tableScrolls ? { tabIndex: 0, role: "region", "aria-label": `${title}, table` } : {})}
      >
        {table}
      </div>
    );
  return (
    <Panel
      title={title}
      description={description}
      source={source}
      className={className}
      // Cells in a row stretch to the tallest; the plot sits at the bottom, so plots side by side line up.
      contentClassName={align === "bottom" ? "mt-auto" : undefined}
      level={level}
      actions={<ViewSwitch title={title} view={view} onView={setView} pending={pending} />}
    >
      {aside === undefined ? (
        body
      ) : (
        <div className="@container/card">
          <div className="grid gap-5 @2xl/card:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] @2xl/card:gap-6">
            {aside}
            <div className="min-w-0">{body}</div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/**
 * Quiet when pressed (a tint and an underline, not the inverted block the range picker uses), so the
 * switch stays below the data in weight. Memoised: a poll re-renders the card, not its switch.
 */
const PRESSED = "data-[state=on]:bg-accent data-[state=on]:text-foreground data-[state=on]:shadow-[inset_0_-2px_0_var(--foreground)] data-[state=on]:hover:bg-accent data-[state=on]:hover:text-foreground";

const ViewSwitch = memo(function ViewSwitch({ title, view, onView, pending }: { title: string; view: "chart" | "table"; onView: (view: "chart" | "table") => void; pending: boolean }) {
  return (
    <ToggleGroup type="single" size="sm" variant="outline" spacing={0} value={view} onValueChange={(value) => value && onView(value as "chart" | "table")} aria-label={`${title}: show as`} disabled={pending}>
      <ToggleGroupItem value="chart" aria-label="Chart" className={PRESSED}>
        <ChartLine aria-hidden="true" />
      </ToggleGroupItem>
      <ToggleGroupItem value="table" aria-label="Table" className={PRESSED}>
        <Table2 aria-hidden="true" />
      </ToggleGroupItem>
    </ToggleGroup>
  );
});
