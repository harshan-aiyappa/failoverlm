import { Construction } from "lucide-react";
import type { GapId } from "@/lib/contracts";
import { GAPS } from "@/lib/gaps";

/** Says plainly that the gateway can't give this yet, what it would take, and where the data is today. */
export function GapNotice({ gap, compact = false }: { gap: GapId; compact?: boolean }) {
  const g = GAPS[gap];
  return (
    <div data-rise role="note" aria-label={g.kind === "missing" ? `Not available yet: ${g.title}` : `${g.title}: done in the config file`} className="rounded-lg border border-dashed bg-card p-4 text-sm">
      <div className="flex items-start gap-3">
        <Construction aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 space-y-2">
          <p className="font-medium">
            {g.title}{" "}
            {/* A gap left on purpose mustn't read as a promised feature. */}
            <span className="font-normal text-muted-foreground">{g.kind === "missing" ? "· not in the v1.0.0 gateway yet" : "· done in the config file, on purpose"}</span>
          </p>
          <p className="text-muted-foreground">
            <span className="text-foreground">Today: </span>
            {g.today}
          </p>
          {compact ? null : (
            <>
              <p className="text-muted-foreground">
                <span className="text-foreground">Needs: </span>
                <code className="mt-1 block w-fit max-w-full rounded bg-background px-1 py-0.5 font-mono text-[0.8em] break-words">{g.needs}</code>
              </p>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {g.guardrails.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
