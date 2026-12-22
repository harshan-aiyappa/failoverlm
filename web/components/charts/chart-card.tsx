"use client";
import { ChartLine, Table2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Source } from "@/lib/contracts";
import { Panel } from "@/components/console/panel";
import { useScrollable } from "@/lib/use-scrollable";

/** Every chart has a table view: the values are never locked behind hover or colour. */
export function ChartCard({ title, description, source, chart, table, className }: { title: string; description?: ReactNode; source?: Source; chart: ReactNode; table: ReactNode; className?: string }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const [tableRef, tableScrolls] = useScrollable<HTMLDivElement>();
  return (
    <Panel
      title={title}
      description={description}
      source={source}
      className={className}
      actions={
        <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(value) => value && setView(value as "chart" | "table")} aria-label={`${title}: show as`}>
          <ToggleGroupItem value="chart" aria-label="Chart">
            <ChartLine aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="table" aria-label="Table">
            <Table2 aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      }
    >
      {view === "chart" ? (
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
