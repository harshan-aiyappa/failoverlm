"use client";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { memo } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RANGES, type Range } from "@/lib/contracts";

const LABEL: Record<Range, string> = { "15m": "15 min", "1h": "1 hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days" };
const WORDS: Record<Range, string> = { "15m": "the last 15 minutes", "1h": "the last hour", "6h": "the last 6 hours", "24h": "the last 24 hours", "7d": "the last 7 days" };

/** A window in words for hints and sentences ("the last hour"), not the picker's token ("1h"). */
export function windowWords(range: Range): string {
  return WORDS[range];
}

/** The time window for every number on the page, kept in the URL (?range=) so a view can be shared. */
export function useRange(): [Range, (range: Range) => void] {
  const [range, setRange] = useQueryState("range", parseAsStringLiteral(RANGES).withDefault("1h"));
  return [range, (next) => void setRange(next)];
}

/** Pages whose numbers follow the picker. A link between two of them keeps the window, so following
 *  Overview → Routing to explain a spike shows the same counts. */
const RANGE_PAGES = new Set(["/", "/providers", "/routing", "/usage", "/budgets"]);

/** Turns a console path into a link that carries the current ?range= when the target uses it. */
export function useRangeHref(): (href: string) => string {
  const [range] = useRange();
  return (href) => (range === "1h" || !RANGE_PAGES.has(href) ? href : `${href}?range=${range}`);
}

/** Memoised: it has no props, so only a change of ?range= renders it again, not every poll above it. */
export const RangePicker = memo(function RangePicker() {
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
      // Room inside the scroller, so it doesn't clip the 3 px focus ring; the negative margin keeps it in place.
      className="-m-[3px] max-w-[calc(100%+6px)] overflow-x-auto p-[3px]"
    >
      {RANGES.map((value) => (
        <ToggleGroupItem key={value} value={value} className="px-2.5 font-mono text-xs">
          {value}
          <span className="sr-only">, last {LABEL[value]}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
});
