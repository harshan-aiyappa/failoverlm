import { cn } from "cn";
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Where a chart would be when the window has nothing to plot: the track lines of an empty plot,
 * with the message on a card-coloured chip so no line runs through the words. Give it the height of
 * the chart it stands in for (and of that chart's loading placeholder), so no state moves the page.
 */
export function EmptyPlot({ children, height, className }: { children: ReactNode; height?: number; className?: string }) {
  return (
    <div data-plot="empty" className={cn("flex items-center justify-center rounded-lg bg-tracks p-3", height === undefined && "h-32", className)} style={height === undefined ? undefined : { height }}>
      <div className="max-w-full rounded-md bg-card px-3 py-1.5 text-center text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

/** Where a chart will be while its numbers load: the chart's own height, so nothing moves when it draws. */
export function PlotLoading({ height }: { height: number }) {
  return <Skeleton data-plot="loading" aria-hidden="true" className="w-full rounded-lg" style={{ height }} />;
}
