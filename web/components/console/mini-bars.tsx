import { cn } from "cn";
import { memo } from "react";
import type { Bar } from "@/components/charts/bars";

/**
 * A short ranked list with a thin bar under each row: a breakdown small enough to read at a glance
 * inside a tile, as text first (label and value), so it needs no chart library, tooltip or table view.
 * The bars are decoration for the eye; the numbers beside them carry the meaning. Neutral unless a
 * row has a colour of its own: `colorOf` gives the CSS colour of the series it matches in a chart
 * beside it, so one thing keeps one colour on the page.
 *
 * Memoised: pass `bars` and `colorOf` as stable values (useBars, useMemo), and a poll that changed
 * nothing doesn't render the list again.
 */
export const MiniBars = memo(function MiniBars({
  bars,
  format,
  label,
  colorOf,
  show = "words",
  className,
}: {
  bars: Bar[];
  format: (value: number) => string;
  /** The list's accessible name. */
  label: string;
  colorOf?: (bar: Bar) => string | undefined;
  /** "values": each row shows its machine value (bar.raw) in mono, with the words in its title. */
  show?: "words" | "values";
  className?: string;
}) {
  const max = Math.max(0, ...bars.map((bar) => bar.value));
  return (
    <ul aria-label={label} className={cn("space-y-2", className)}>
      {bars.map((bar) => (
        <li key={bar.raw ?? bar.label} data-mini-bar className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 text-xs">
          {/* Wraps rather than truncates: the whole label without a pointer (the title holds the machine value). */}
          {show === "values" && bar.raw !== undefined ? (
            <span className="font-mono break-words text-muted-foreground" title={bar.label}>
              {bar.raw}
            </span>
          ) : (
            <span className="break-words text-muted-foreground" title={bar.raw}>
              {bar.label}
            </span>
          )}
          <span className="font-medium tabular-nums">{format(bar.value)}</span>
          <span aria-hidden="true" className="col-span-2 block h-1 overflow-hidden rounded-full bg-muted">
            {/* In forced colours the fill would turn into the track's Canvas; it takes the text colour instead. */}
            <span
              className="block h-full rounded-full bg-(--bar) forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none"
              style={{ width: `${max > 0 ? Math.max(2, (bar.value / max) * 100) : 0}%`, ["--bar" as string]: colorOf?.(bar) ?? "var(--chart-neutral)" }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
});
