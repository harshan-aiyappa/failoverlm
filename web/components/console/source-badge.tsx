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
 * impossible to miss.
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
      className={cn("inline-flex w-fit shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.08em] uppercase", live ? "text-good" : "text-muted-foreground", className)}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full bg-current", live && "animate-pulse motion-reduce:animate-none")} />
      {LABEL[source]}
    </span>
  );
}

type Health = "ok" | "off" | "down";
export function StatusDot({ health, label }: { health: Health; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className="relative inline-flex size-2 shrink-0">
        {health === "ok" ? <span className="absolute inset-0 animate-ping-soft rounded-full bg-good" /> : null}
        <span className={cn("relative size-2 rounded-full", health === "ok" && "bg-good", health === "off" && "bg-muted-foreground/40", health === "down" && "bg-bad")} />
      </span>
      <span>{label}</span>
    </span>
  );
}
