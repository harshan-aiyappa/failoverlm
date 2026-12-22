import { cn } from "cn";

/**
 * The FailoverLM mark: a line that, where its track breaks, steps across to the next one and carries
 * on. The same "switch" shape draws each route's chain on the Routing page.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn("size-5", className)} fill="none">
      <path d="M3 8.5h6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M13 8.5h1.5" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" strokeLinecap="round" />
      <path d="M9.5 8.5 14 15.5h7" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9.5" cy="8.5" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight">
      <LogoMark />
      <span>
        Failover<span className="text-muted-foreground">LM</span>
      </span>
    </span>
  );
}
