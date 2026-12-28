import type { Envelope } from "@/lib/contracts";
import { clock } from "@/lib/format";

/**
 * When the numbers on the page were read: the Live badge pulses, but metrics refresh every 30 s on
 * top of the gateway's 10 s export, so "live" alone overstates it. Nothing shows until the first read.
 */
export function Freshness({ data }: { data: Envelope<unknown> | undefined }) {
  if (data?.state !== "ok") return null;
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      as of <time dateTime={data.fetchedAt}>{clock(data.fetchedAt)}</time>
    </p>
  );
}
