import { cn } from "cn";
import { memo, type ReactNode } from "react";

/**
 * A single number with its label (the dataviz stat-tile contract): sentence-case label, the value
 * in the UI sans with proportional figures, and a line of context. No sparkline unless there is a
 * real series behind it. Same edge as a card (a ring), so tiles and cards line up in one grid.
 * Memoised: its props are text, so a poll that changed nothing doesn't render it again.
 */
export const StatTile = memo(function StatTile({
  label,
  value,
  hint,
  tone,
  className,
}: {
  label: string;
  /** null while the number loads: a placeholder the value's height, so the tile doesn't change size. */
  value: ReactNode | null;
  hint?: ReactNode;
  tone?: "good" | "warn" | "bad" | "failover";
  className?: string;
}) {
  return (
    <div data-rise className={cn("min-w-0 rounded-xl bg-card p-4 ring-1 ring-foreground/10", className)}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          // Wraps rather than truncates, so a value stays whole with wider text spacing (WCAG 1.4.12).
          "mt-1.5 text-2xl font-semibold tracking-tight break-words",
          tone === "good" && "text-good",
          tone === "warn" && "text-warn",
          tone === "bad" && "text-bad",
          tone === "failover" && "text-failover",
        )}
      >
        {/* A span, not <Skeleton> (a div): it sits inside the value's <p>. */}
        {value === null ? <span aria-hidden="true" className="inline-block h-6 w-20 animate-pulse rounded-md bg-muted align-middle" /> : value}
      </p>
      {hint ? <p className="mt-1 text-xs text-pretty text-muted-foreground">{hint}</p> : null}
    </div>
  );
});
