"use client";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RANGES, type Range } from "@/lib/contracts";

const LABEL: Record<Range, string> = { "15m": "15 min", "1h": "1 hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days" };

/** The time window for every number on the page, kept in the URL (?range=) so a view can be shared. */
export function useRange(): [Range, (range: Range) => void] {
  const [range, setRange] = useQueryState("range", parseAsStringLiteral(RANGES).withDefault("1h"));
  return [range, (next) => void setRange(next)];
}

export function RangePicker() {
  const [range, setRange] = useRange();
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      value={range}
      onValueChange={(value) => value && setRange(value as Range)}
      aria-label="Time window"
      className="max-w-full overflow-x-auto"
    >
      {RANGES.map((value) => (
        <ToggleGroupItem key={value} value={value} className="px-2.5 font-mono text-xs">
          {value}
          <span className="sr-only">, last {LABEL[value]}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
