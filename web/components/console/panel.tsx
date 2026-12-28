import { cn } from "cn";
import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Source } from "@/lib/contracts";
import { SourceBadge } from "./source-badge";

/**
 * A titled card that always says where its numbers come from. The header wraps: on a phone the
 * controls drop under the title instead of squeezing it.
 *
 * Its title is an h2, the level under the page's h1. A panel inside a section that has its own h2
 * passes `level={3}`.
 */
export function Panel({
  title,
  description,
  source,
  actions,
  children,
  className,
  contentClassName,
  level = 2,
  headingId,
  titleClassName,
}: {
  title: string;
  /** For a title that is a name from the config (a route), set in mono like everywhere else. */
  titleClassName?: string;
  level?: 2 | 3;
  /** For a section labelled by this panel's title (aria-labelledby). */
  headingId?: string;
  description?: ReactNode;
  /** "pending": the numbers are loading; a placeholder holds the badge's place. */
  source?: Source | "pending";
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <Card className={cn("min-w-0 gap-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-(--card-spacing)">
        <div className="min-w-[min(100%,14rem)] flex-1 space-y-1">
          <Heading id={headingId} className={cn("text-sm leading-snug font-medium", titleClassName)}>
            {title}
          </Heading>
          {description || source ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {source === "pending" ? <Skeleton aria-hidden="true" className="h-5 w-28 rounded-full" /> : source ? <SourceBadge source={source} /> : null}
              {description ? <span>{description}</span> : null}
            </div>
          ) : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      <CardContent className={cn("min-w-0", contentClassName)}>{children}</CardContent>
    </Card>
  );
}
