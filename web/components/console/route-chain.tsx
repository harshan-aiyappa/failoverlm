import { cn } from "cn";
import { Lock } from "lucide-react";
import type { RouteView } from "@/lib/contracts";
import { METHOD } from "@/lib/labels";

/**
 * Container-query layouts, so a chain is either all in a row or all in a column, never a row that
 * wraps and leaves a connector alone on the next line. Which one depends on the chain's own width
 * (the card it's in), and the width a row needs grows with the number of targets. Full class names
 * only: Tailwind finds classes by reading the source.
 */
const ROW = {
  sm: { ol: "@sm:flex-row @sm:items-stretch", li: "@sm:flex-row @sm:items-center", link: "@sm:grid @sm:grid-rows-[1fr_auto_1fr] @sm:justify-items-center @sm:px-2 @sm:py-0", spacer: "@sm:block", svg: "@sm:rotate-0", text: "@sm:max-w-28 @sm:text-center" },
  lg: { ol: "@lg:flex-row @lg:items-stretch", li: "@lg:flex-row @lg:items-center", link: "@lg:grid @lg:grid-rows-[1fr_auto_1fr] @lg:justify-items-center @lg:px-2 @lg:py-0", spacer: "@lg:block", svg: "@lg:rotate-0", text: "@lg:max-w-28 @lg:text-center" },
  "3xl": { ol: "@3xl:flex-row @3xl:items-stretch", li: "@3xl:flex-row @3xl:items-center", link: "@3xl:grid @3xl:grid-rows-[1fr_auto_1fr] @3xl:justify-items-center @3xl:px-2 @3xl:py-0", spacer: "@3xl:block", svg: "@3xl:rotate-0", text: "@3xl:max-w-28 @3xl:text-center" },
  "5xl": { ol: "@5xl:flex-row @5xl:items-stretch", li: "@5xl:flex-row @5xl:items-center", link: "@5xl:grid @5xl:grid-rows-[1fr_auto_1fr] @5xl:justify-items-center @5xl:px-2 @5xl:py-0", spacer: "@5xl:block", svg: "@5xl:rotate-0", text: "@5xl:max-w-28 @5xl:text-center" },
} as const;

/** The narrowest container a chain of `count` targets fits in as a row: a target card is about 8 rem, a labelled link about 8 rem, a bare one 3 rem. */
/** The switch: a track that breaks and steps across to the next one. Violet, since it means a failover. */
export function SwitchGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 20" className={cn("shrink-0 text-failover", className)} aria-hidden="true">
      <path d="M1 6h9l7 8h14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 6h4" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function rowFrom(count: number, compact: boolean): keyof typeof ROW {
  if (compact) return count <= 2 ? "sm" : count === 3 ? "lg" : "3xl";
  return count <= 2 ? "lg" : count === 3 ? "3xl" : "5xl";
}

/**
 * A route as a track: the first target, then each one that takes over when the one before breaks,
 * with how it carries on.
 */
export function RouteChain({ route, compact = false, longest }: { route: RouteView; compact?: boolean; longest?: number }) {
  if (route.tiers !== null) return <TierSplit name={route.name} tiers={route.tiers} localOnly={route.localOnly} compact={compact} />;
  // The page's longest chain sets the width every chain turns into a row at, so one page never shows a
  // column next to a row.
  const from = rowFrom(Math.max(route.targets.length, longest ?? 0), compact);
  const row = ROW[from];
  return (
    <div className="@container space-y-2">
      <ol aria-label={`Route ${route.name}: ${route.targets.length} targets in order`} data-row-from={from} className={cn("flex flex-col gap-0", row.ol)}>
        {route.targets.map((target, index) => (
          <li key={`${target.provider}/${target.model}/${index}`} className={cn("flex min-w-0 flex-col", row.li)}>
            {index > 0 ? (
              <div className={cn("flex items-center gap-2 py-1.5 pl-4", row.link)} aria-hidden={compact || undefined}>
                {/* In a row: an empty cell as tall as the label, above the glyph, so the glyph sits on the boxes' midline. */}
                {compact ? null : <span aria-hidden="true" className={cn("hidden", row.spacer)} />}
                <SwitchGlyph className={cn("h-5 w-8 rotate-90", row.svg)} />
                {compact ? null : (
                  <span className={cn("text-[11px] text-muted-foreground", row.text)}>
                    on a break, {METHOD[target.continuation]?.does ?? target.continuation} ({target.continuation})
                  </span>
                )}
              </div>
            ) : null}
            <div data-target className={cn("min-w-0 rounded-lg border bg-card px-3 py-2", index === 0 && "border-primary/40")}>
              <p className="text-[11px] text-muted-foreground">
                {index === 0 ? "First" : `Then ${index + 1}`} · {target.provider}
              </p>
              <p className="truncate font-mono text-sm">{target.model}</p>
            </div>
          </li>
        ))}
      </ol>
      {/* A fact about the route, not a step in it: its own line under the chain. */}
      {route.localOnly && !compact ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="size-3.5" /> Local only: data stays on this machine
        </p>
      ) : null}
    </div>
  );
}

/**
 * A tiered route (ADR 0010): no chain of its own. Each request goes to the fast or the strong route,
 * chosen before the first token from how hard the request looks; each tier then runs its own chain.
 */
function TierSplit({ name, tiers, localOnly, compact }: { name: string; tiers: NonNullable<RouteView["tiers"]>; localOnly: boolean; compact: boolean }) {
  const rows = [
    { tier: "fast", when: `Scores under ${tiers.threshold}`, route: tiers.fast },
    { tier: "strong", when: `Scores ${tiers.threshold} or more`, route: tiers.strong },
  ];
  return (
    <div className="@container space-y-2">
      <ul aria-label={`Route ${name}: picks the fast or the strong route per request, by how hard it looks`} className="grid gap-2 @sm:grid-cols-2">
        {rows.map((row) => (
          <li key={row.tier} data-tier={row.tier} className={cn("min-w-0 rounded-lg border bg-card px-3 py-2", row.tier === "strong" && "border-primary/40")}>
            <p className="text-[11px] text-muted-foreground">
              {row.tier === "fast" ? "Fast" : "Strong"} · {row.when}
            </p>
            <p className="truncate font-mono text-sm">{row.route}</p>
          </li>
        ))}
      </ul>
      {compact ? null : (
        <p className="text-xs text-muted-foreground">
          Scored by the {tiers.scorer} before the first token; each tier then tries its own targets.{" "}
          {tiers.override ? "A key made with --choose-tier may pick the tier with x-failoverlm-tier." : "Callers can't pick the tier."}
        </p>
      )}
      {localOnly && !compact ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="size-3.5" /> Local only: both tiers keep data on this machine
        </p>
      ) : null}
    </div>
  );
}
