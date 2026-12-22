import { cn } from "cn";
import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import type { Source } from "@/lib/contracts";
import { SourceBadge } from "./source-badge";

/**
 * A titled card that always says where its numbers come from. The header wraps: on a phone the
 * controls drop under the title instead of squeezing it.
 */
export function Panel({
  title,
  description,
  source,
  actions,
  children,
  className,
  contentClassName,
}: {
  title: string;
  description?: ReactNode;
  source?: Source;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={cn("min-w-0 gap-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-(--card-spacing)">
        <div className="min-w-[min(100%,14rem)] flex-1 space-y-1">
          <h3 className="text-sm leading-snug font-medium">{title}</h3>
          {description || source ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {source ? <SourceBadge source={source} /> : null}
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
