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

/** Sidebar footer: what this console can read right now. */
export function SourcesSummary() {
  const { data } = useStatus();
  const rows: [string, SourceStatus | undefined][] = [
    ["Gateway", data?.gateway],
    ["Metrics", data?.prometheus],
    ["Config", data?.config],
  ];
  return (
    <Link
      href="/settings#sources"
      className="block rounded-md p-2 text-xs outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      aria-label="Data sources: open Settings"
    >
      <p className="mb-1.5 font-medium text-sidebar-foreground">Data sources</p>
      <ul className="space-y-1 text-muted-foreground">
        {rows.map(([name, source]) => (
          <li key={name} className="flex items-center justify-between gap-2">
            <span>{name}</span>
            <StatusDot health={health(source)} label={word(source)} />
          </li>
        ))}
        {data?.fixtures ? <li className="pt-1 font-medium text-warn">Fixtures on: some pages show synthetic data</li> : null}
      </ul>
    </Link>
  );
}
