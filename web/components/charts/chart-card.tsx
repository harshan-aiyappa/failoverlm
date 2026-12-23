"use client";
import { ChartLine, Table2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Source } from "@/lib/contracts";
import { Panel } from "@/components/console/panel";
import { useScrollable } from "@/lib/use-scrollable";

/** Every chart has a table view: the values are never locked behind hover or colour. */
export function ChartCard({
  title,
  description,
  source,
  chart,
  table,
  className,
  level,
}: {
  title: string;
  /** The title's heading level; see Panel. */
  level?: 2 | 3;
  description?: ReactNode;
  /** "pending" while the numbers load: the card keeps its shape and the switch waits. */
  source?: Source | "pending";
  chart: ReactNode;
  table: ReactNode;
  className?: string;
}) {
  const pending = source === "pending";
  const [view, setView] = useState<"chart" | "table">("chart");
  const [tableRef, tableScrolls] = useScrollable<HTMLDivElement>();
  return (
    <Panel
      title={title}
      description={description}
      source={source}
      className={className}
      level={level}
      actions={
        <ToggleGroup type="single" size="sm" variant="outline" spacing={0} value={view} onValueChange={(value) => value && setView(value as "chart" | "table")} aria-label={`${title}: show as`} disabled={pending}>
          <ToggleGroupItem value="chart" aria-label="Chart">
            <ChartLine aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="table" aria-label="Table">
            <Table2 aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      }
    >
      {view === "chart" || pending ? (
        chart
      ) : (
        <div
          ref={tableRef}
          className="no-scrollbar max-h-80 overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          {...(tableScrolls ? { tabIndex: 0, role: "region", "aria-label": `${title}, table` } : {})}
        >
          {table}
        </div>
      )}
    </Panel>
  );
}
