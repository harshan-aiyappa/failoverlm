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

/** Says where a panel's numbers come from. A fixture is impossible to miss. */
export function SourceBadge({ source, className }: { source: Source; className?: string }) {
  const fixture = source === "fixture";
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 font-normal",
        fixture && "border-warn/50 bg-warn-tint text-warn",
        (source === "prometheus" || source === "gateway") && "text-good",
        className,
      )}
      data-source={source}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full bg-current", (source === "prometheus" || source === "gateway") && "animate-pulse motion-reduce:animate-none")} />
      {LABEL[source]}
    </Badge>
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
