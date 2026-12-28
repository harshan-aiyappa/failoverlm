import { cn } from "cn";

/**
 * The FailoverLM mark: a line that, where its track breaks, steps across to the next one and carries
 * on. The same "switch" shape draws each route's chain on the Routing page. It tells the backdrop's
 * story in the console's two colours: the answer runs in signal cyan, and after the break the
 * failover violet carries it on. The tile is dark in both themes, so the mark takes the dark tokens.
 * At this size (under 20 px) the faint stub of the old track would be a pixel, so it's left out.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn("dark size-5", className)} fill="none">
      <path d="M3 8.5h6.5" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" />
      <path d="M9.5 8.5 14 15.5h7" stroke="var(--failover)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9.5" cy="8.5" r="1.6" fill="currentColor" />
    </svg>
  );
}

/** The mark on its tile, as in the favicon: the same object in the tab and on the page. */
export function LogoTile({ className }: { className?: string }) {
  return (
    <span className={cn("grid size-7 shrink-0 place-items-center rounded-[7px] bg-foreground text-background dark:bg-card dark:text-foreground dark:ring-1 dark:ring-border", className)}>
      <LogoMark className="size-[18px]" />
    </span>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoTile />
      <span data-wordmark className="flex items-baseline gap-1.5 leading-none">
        <span className="font-semibold tracking-tight">
          Failover<span className="text-muted-foreground">LM</span>
        </span>{" "}
        <span className="font-mono text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">Console</span>
      </span>
    </span>
  );
}
