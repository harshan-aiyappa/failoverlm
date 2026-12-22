import { cn } from "cn";
import { Lock } from "lucide-react";
import type { RouteView } from "@/lib/contracts";

const METHOD: Record<string, string> = {
  prefill: "continues the text (prefill)",
  instruction: "continues by instruction",
  restart: "starts over",
};

/**
 * A route as a track: the first target, then each one that takes over when the one before breaks,
 * with how it carries on. Vertical on a phone, horizontal from md up.
 */
export function RouteChain({ route, compact = false }: { route: RouteView; compact?: boolean }) {
  return (
    <ol aria-label={`Route ${route.name}: ${route.targets.length} targets in order`} className="flex flex-col gap-0 md:flex-row md:flex-wrap md:items-stretch">
      {route.targets.map((target, index) => (
        <li key={`${target.provider}/${target.model}/${index}`} className="flex flex-col md:flex-row md:items-center">
          {index > 0 ? (
            <div className="flex items-center gap-2 py-1.5 pl-4 md:flex-col md:justify-center md:px-2 md:py-0" aria-hidden={compact || undefined}>
              <svg viewBox="0 0 32 20" className="h-5 w-8 shrink-0 rotate-90 text-failover md:rotate-0" aria-hidden="true">
                <path d="M1 6h9l7 8h14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M14 6h4" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.75" strokeLinecap="round" />
              </svg>
              {compact ? null : <span className="text-[11px] text-muted-foreground md:max-w-28 md:text-center">on a break, {METHOD[target.continuation] ?? target.continuation}</span>}
            </div>
          ) : null}
          <div className={cn("min-w-0 rounded-lg border bg-card px-3 py-2", index === 0 && "border-primary/40")}>
            <p className="text-[11px] text-muted-foreground">{index === 0 ? "First" : `Then ${index + 1}`} · {target.provider}</p>
            <p className="truncate font-mono text-sm">{target.model}</p>
          </div>
        </li>
      ))}
      {route.localOnly && !compact ? (
        <li className="flex items-center gap-1.5 pt-2 text-xs text-muted-foreground md:pt-0 md:pl-3">
          <Lock aria-hidden="true" className="size-3.5" /> Local only: data stays on this machine
        </li>
      ) : null}
    </ol>
  );
}
