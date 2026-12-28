"use client";
import Link from "next/link";
import type { SourceStatus } from "@/lib/contracts";
import { useStatus } from "@/lib/queries";
import { StatusDot } from "./source-badge";

function health(source: SourceStatus | undefined): "ok" | "off" | "down" {
  if (source === undefined || !source.configured) return "off";
  return source.reachable ? "ok" : "down";
}

function word(source: SourceStatus | undefined): string {
  if (source === undefined) return "checking";
  if (!source.configured) return "not set";
  return source.reachable ? "connected" : "unreachable";
}

/** Sidebar footer: what this console can read right now. `fixtures` comes from the server, not the status poll. */
export function SourcesSummary({ fixtures }: { fixtures: boolean }) {
  const { data } = useStatus();
  const rows: [string, SourceStatus | undefined][] = [
    ["Gateway", data?.gateway],
    ["Metrics", data?.prometheus],
    ["Config", data?.config],
  ];
  return (
    // A named region: outside the nav, the sidebar's status would otherwise sit in no landmark at all.
    <section aria-label="Data sources" className="relative rounded-md p-2 text-xs hover:bg-sidebar-accent has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-sidebar-ring">
      {/* The heading is the link; ::after stretches it over the card so the whole card is the target. */}
      <Link href="/settings#sources" className="mb-1.5 block font-medium text-sidebar-foreground outline-none after:absolute after:inset-0 after:rounded-md">
        Data sources
      </Link>
      <ul className="space-y-1 text-muted-foreground">
        {rows.map(([name, source]) => (
          <li key={name} className="flex items-center justify-between gap-2">
            <span>{name}</span>
            <StatusDot health={health(source)} label={word(source)} pulse />
          </li>
        ))}
        {fixtures ? <li className="pt-1 font-medium text-warn">Fixtures on: some pages show synthetic data</li> : null}
      </ul>
    </section>
  );
}
