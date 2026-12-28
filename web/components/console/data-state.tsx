"use client";
import type { UseQueryResult } from "@tanstack/react-query";
import { cn } from "cn";
import { AlertTriangle, PlugZap, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Envelope, Source } from "@/lib/contracts";
import { GapNotice } from "./gap-notice";

export interface OkMeta {
  source: Source;
  fetchedAt: string;
  note?: string;
  /** Previous data shown while new data loads (a filter changed). */
  stale: boolean;
}

/**
 * One way to render any panel's data: loading, the console's own failure, a source that isn't
 * connected, an endpoint the gateway doesn't have, the source's error, or the data. Every page uses
 * it, so no panel can show a blank or a made-up number when its source isn't there.
 */
export function DataState<T>({
  query,
  children,
  skeleton = <Skeleton className="h-40 w-full" />,
  compactGap,
}: {
  query: UseQueryResult<Envelope<T>>;
  children: (data: T, meta: OkMeta) => ReactNode;
  skeleton?: ReactNode;
  compactGap?: boolean;
}) {
  if (query.isPending) return <Frame pending>{skeleton}</Frame>;
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertTriangle aria-hidden="true" />
        <AlertTitle>The console couldn&apos;t load this</AlertTitle>
        <AlertDescription>
          <p>{query.error.message}</p>
          <RetryButton onRetry={() => void query.refetch()} busy={query.isFetching} />
        </AlertDescription>
      </Alert>
    );
  }
  const body = query.data;
  switch (body.state) {
    case "ok":
      return <Frame stale={query.isPlaceholderData}>{children(body.data, { source: body.source, fetchedAt: body.fetchedAt, note: body.note, stale: query.isPlaceholderData })}</Frame>;
    case "missing_endpoint":
      return <GapNotice gap={body.gap} compact={compactGap} />;
    case "not_connected":
      return <NotConnected reason={body.reason} howToConnect={body.howToConnect} />;
    case "error":
      // The title doesn't say the source answered: a refused or silent connection lands here too, and the
      // message underneath says which it was.
      return (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>{body.source === "prometheus" ? "No numbers from Prometheus" : "This source couldn't be read"}</AlertTitle>
          <AlertDescription>
            <p className="break-words">{body.message}</p>
            <RetryButton onRetry={() => void query.refetch()} busy={query.isFetching} />
          </AlertDescription>
        </Alert>
      );
  }
}

/**
 * The loading state and the data in the same tree, the content at the same place in both: a skeleton
 * that is the same component as the content (Overview's grid) is then updated when the numbers arrive,
 * not thrown away and built again, so its cells don't rise in a second time. While loading it is a
 * status with words: an aria-label on a plain div is ignored by screen readers.
 */
function Frame({ pending = false, stale = false, children }: { pending?: boolean; stale?: boolean; children: ReactNode }) {
  return (
    <div
      role={pending ? "status" : undefined}
      aria-busy={pending || stale || undefined}
      className={cn(!pending && "transition-opacity duration-(--duration-fast)", stale && "opacity-60")}
    >
      {pending ? <span className="sr-only">Loading</span> : null}
      {children}
    </div>
  );
}

export function NotConnected({ reason, howToConnect }: { reason: string; howToConnect?: string }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed bg-muted/30 p-4 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <PlugZap aria-hidden="true" className="size-4 text-muted-foreground" />
        {reason}
      </p>
      {howToConnect ? <p className="max-w-[70ch] text-muted-foreground">{howToConnect}</p> : null}
    </div>
  );
}

function RetryButton({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <Button variant="outline" size="sm" className="mt-2" onClick={onRetry} disabled={busy}>
      <RotateCw aria-hidden="true" className={cn(busy && "animate-spin")} />
      {busy ? "Trying again…" : "Try again"}
    </Button>
  );
}
