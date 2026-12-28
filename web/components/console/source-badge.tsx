import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import type { Source } from "@/lib/contracts";

const LABEL: Record<Source, string> = {
  gateway: "Live · gateway",
  prometheus: "Live · Prometheus",
  config: "Config file",
  fixture: "Fixture · not live data",
  "local-stack": "Local test stack",
};

/**
 * Says where a panel's numbers come from. Most sources are a quiet mono eyebrow (echoing the
 * wordmark's CONSOLE tag) rather than one more pill on every card; a fixture stays a loud amber pill,
 * impossible to miss. Live is the signal cyan, still: green is kept for outcomes (answered, went well).
 */
export function SourceBadge({ source, className }: { source: Source; className?: string }) {
  const live = source === "prometheus" || source === "gateway";
  if (source === "fixture") {
    return (
      <Badge variant="outline" className={cn("gap-1.5 border-warn/50 bg-warn-tint font-normal text-warn", className)} data-source={source}>
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
        {LABEL[source]}
      </Badge>
    );
  }
  return (
    <span
      data-source={source}
      className={cn("inline-flex w-fit shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.08em] uppercase", live ? "text-primary" : "text-muted-foreground", className)}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", live ? "bg-signal" : "bg-current")} />
      {LABEL[source]}
    </span>
  );
}

type Health = "ok" | "off" | "down";
/**
 * A source's health: cyan when connected. Only `pulse` dots breathe (the sidebar's, one place on every
 * page); the rest stay still, so a page doesn't have a dozen loops running at once.
 */
export function StatusDot({ health, label, pulse = false }: { health: Health; label: string; pulse?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="relative inline-flex size-2 shrink-0">
        {health === "ok" && pulse ? <span className="absolute inset-0 animate-ping-soft rounded-full bg-signal" /> : null}
        <span className={cn("relative size-2 rounded-full", health === "ok" && "bg-signal", health === "off" && "bg-muted-foreground/40", health === "down" && "bg-bad")} />
      </span>
      <span>{label}</span>
    </span>
  );
}
