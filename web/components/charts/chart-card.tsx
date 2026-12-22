"use client";
import { ChartLine, Table2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Source } from "@/lib/contracts";
import { Panel } from "@/components/console/panel";

/** Every chart has a table view: the values are never locked behind hover or colour. */
export function ChartCard({ title, description, source, chart, table, className }: { title: string; description?: ReactNode; source?: Source; chart: ReactNode; table: ReactNode; className?: string }) {
  const [view, setView] = useState<"chart" | "table">("chart");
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
      {view === "chart" ? chart : <div className="no-scrollbar max-h-80 overflow-y-auto">{table}</div>}
    </Panel>
  );
}
