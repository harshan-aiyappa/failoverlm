import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * A single number with its label (the dataviz stat-tile contract): sentence-case label, the value
 * in the UI sans with proportional figures, and a line of context. No sparkline unless there is a
 * real series behind it.
 */
export function StatTile({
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
    <div data-rise className={cn("min-w-0 rounded-xl border bg-card p-4", className)}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1.5 truncate text-2xl font-semibold tracking-tight",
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
}
