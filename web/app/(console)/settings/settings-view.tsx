"use client";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { THEMES } from "@/components/console/theme-toggle";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { StatusDot } from "@/components/console/source-badge";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SourceStatus } from "@/lib/contracts";
import { ago, ms, timestamp } from "@/lib/format";
import { useConfig, useStatus } from "@/lib/queries";

/** The console's environment, by name only: the values stay on the server. */
export const ENV_VARS = [
  { name: "FAILOVERLM_GATEWAY_URL", what: "The gateway the playground sends to and the header checks.", unset: "http://127.0.0.1:8080" },
  { name: "FAILOVERLM_PROMETHEUS_URL", what: "Prometheus's HTTP API, for every chart and live number.", unset: "Charts say “not connected”." },
  { name: "FAILOVERLM_CONFIG_PATH", what: "The gateway's JSON config file, read-only: routes, providers, prices, budgets.", unset: "Config panels say “not connected”." },
  { name: "FAILOVERLM_CONSOLE_FIXTURES", what: "1 shows labelled synthetic rows where the gateway has no endpoint yet (request logs, keys).", unset: "0: those pages explain the gap instead." },
  { name: "FAILOVERLM_LOCAL_STACK_URL", what: "The local test stack's control port, for breaking an answer on purpose in the playground.", unset: "No failure scripting." },
] as const;

const SOURCES: { key: "gateway" | "prometheus" | "config" | "localStack"; name: string; role: string }[] = [
  { key: "gateway", name: "Gateway", role: "health; the playground's requests" },
  { key: "prometheus", name: "Prometheus", role: "every chart and live number" },
  { key: "config", name: "Config file", role: "routes, providers, prices, budgets" },
  { key: "localStack", name: "Local test stack", role: "breaking answers on purpose" },
];

const subscribe = () => () => {};
/** True after hydration: the stored theme is only known in the browser. */
const useHydrated = () => useSyncExternalStore(subscribe, () => true, () => false);

function health(source: SourceStatus): "ok" | "off" | "down" {
  if (!source.configured) return "off";
  return source.reachable ? "ok" : "down";
}

export function SettingsView() {
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const status = useStatus();
  const config = useConfig();
  return (
    <>
      <PageHeader title="Settings" lead="How this console looks, where its numbers come from, and who can open it. Routes, budgets and keys are changed in the gateway's config and CLI, not here." />
      <div className="space-y-4">
        <Panel title="Appearance">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p id="theme-label" className="text-sm text-muted-foreground">
              Theme
            </p>
            {hydrated ? (
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby="theme-label"
                value={theme ?? "system"}
                onValueChange={(value) => {
                  if (value !== "") setTheme(value);
                }}
              >
                {THEMES.map((option) => (
                  <ToggleGroupItem key={option.value} value={option.value} aria-label={option.label}>
                    <option.icon aria-hidden="true" />
                    <span>{option.value === "system" ? "System" : option.label}</span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            ) : (
              <Skeleton className="h-9 w-64" />
            )}
          </div>
        </Panel>

        <Panel title="Data sources" description={status.data ? `Checked ${ago(status.data.checkedAt)}, every 15 s` : "Checking…"}>
          <div id="sources" className="scroll-mt-20">
            {status.data === undefined ? (
              status.isError ? (
                <p className="text-sm text-destructive">The console&apos;s own server didn&apos;t answer: {status.error.message}</p>
              ) : (
                <Skeleton className="h-40" />
              )
            ) : (
              <div className="space-y-3">
                <div className="overflow-x-auto rounded-lg border">
                  <Table aria-label="Data sources">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Source</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Where</TableHead>
                        <TableHead className="text-right">Answered in</TableHead>
                        <TableHead>Detail</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {SOURCES.map(({ key, name, role }) => {
                        const source = status.data[key];
                        const h = health(source);
                        return (
                          <TableRow key={key}>
                            <TableCell>
                              <p className="font-medium">{name}</p>
                              <p className="text-xs text-muted-foreground">{role}</p>
                            </TableCell>
                            <TableCell>
                              <StatusDot health={h} label={h === "ok" ? "connected" : h === "off" ? "not set" : "unreachable"} />
                            </TableCell>
                            <TableCell className="font-mono text-xs">{source.target ?? "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">{ms(source.latencyMs)}</TableCell>
                            <TableCell className="max-w-72 text-xs whitespace-normal text-muted-foreground">{source.detail ?? ""}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  Development fixtures:{" "}
                  {status.data.fixtures ? (
                    <Badge variant="outline" className="border-warn/40 bg-warn-tint text-warn">
                      on: request logs and keys show synthetic rows, each labelled
                    </Badge>
                  ) : (
                    <Badge variant="outline">off</Badge>
                  )}
                </p>
                {config.data?.state === "ok" ? (
                  <p className="text-xs text-muted-foreground">
                    Config read from <span className="font-mono">{config.data.data.file}</span>, last changed {timestamp(config.data.data.modifiedAt)}. The gateway
                    runs the config it started with: if the file changed since, restart the gateway to match.
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </Panel>

        <Panel title="Environment" description="Set where the console starts; values stay on its server">
          <div className="overflow-x-auto rounded-lg border">
            <Table aria-label="Environment variables">
              <TableHeader>
                <TableRow>
                  <TableHead>Variable</TableHead>
                  <TableHead>What it's for</TableHead>
                  <TableHead>When unset</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ENV_VARS.map((row) => (
                  <TableRow key={row.name}>
                    <TableCell className="font-mono text-xs">{row.name}</TableCell>
                    <TableCell className="min-w-56 text-sm whitespace-normal">{row.what}</TableCell>
                    <TableCell className="min-w-40 text-sm whitespace-normal text-muted-foreground">{row.unset}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Panel>

        <Panel title="Access" description="Who can open this console">
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              It listens on 127.0.0.1 only and has no sign-in, like Grafana in the gateway&apos;s docker-compose. Anyone on this machine can open it; nobody
              else can reach it. Keys typed into the playground stay in that browser tab&apos;s memory and are sent only with that request.
            </p>
            <GapNotice gap="console-login" compact />
          </div>
        </Panel>
      </div>
    </>
  );
}
