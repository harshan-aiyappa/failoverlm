import type { ReactNode } from "react";

export function PageHeader({ title, lead, actions }: { title: string; lead: ReactNode; actions?: ReactNode }) {
  return (
    <div data-rise className="mb-6 flex flex-col gap-4 md:mb-8 xl:flex-row xl:items-end xl:justify-between">
      <div className="min-w-0 space-y-1.5">
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{title}</h1>
        <p className="max-w-[68ch] text-sm text-pretty text-muted-foreground">{lead}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
