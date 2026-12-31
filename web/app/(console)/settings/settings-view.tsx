"use client";
import { Monitor, Pause } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { THEMES } from "@/components/console/theme-toggle";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { StatusDot } from "@/components/console/source-badge";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SourceStatus } from "@/lib/contracts";
import { ago, ms, timestamp } from "@/lib/format";
import { useMotion, type Motion } from "@/lib/motion";
import { useConfig, useStatus } from "@/lib/queries";

/** "just now" for the first 10 s ("now" alone read as a label), then "12 seconds ago" and on. */
export function checkedWhen(iso: string, now = Date.now()): string {
  return Math.abs(now - Date.parse(iso)) < 10_000 ? "just now" : ago(iso, now);
}

/** The console's environment, by name only: the values stay on the server. */
export const ENV_VARS = [
  { name: "FAILOVERLM_GATEWAY_URL", what: "The gateway the playground sends to; its /health is checked every 15 s.", unset: "http://127.0.0.1:8080" },
  { name: "FAILOVERLM_PROMETHEUS_URL", what: "Prometheus's HTTP API, for every chart and live number.", unset: "Charts say “not connected”." },
  { name: "FAILOVERLM_CONFIG_PATH", what: "The gateway's JSON config file, read-only: routes, providers, prices, budgets.", unset: "Config panels say “not connected”." },
  { name: "FAILOVERLM_CONSOLE_FIXTURES", what: "1 shows labelled synthetic rows where the gateway has no endpoint yet (the request log, keys).", unset: "off; those pages explain the gap instead." },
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
  const [motion, setMotion] = useMotion();
  const hydrated = useHydrated();
  const status = useStatus();
  const config = useConfig();
  return (
    <>
      <PageHeader title="Settings" lead="How this console looks, where its numbers come from, and who can open it. Routes, budgets and keys are changed in the gateway's config and CLI, not here." />
      <div className="space-y-4">
        <Panel title="Appearance">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p id="theme-label" className="text-sm text-muted-foreground">
                Theme
              </p>
              {/* Drawn before hydration too, with nothing pressed (the stored theme is only known in the browser), so it never changes size. */}
              <ToggleGroup
                type="single"
                variant="outline"
                spacing={0}
                aria-labelledby="theme-label"
                value={hydrated ? (theme ?? "system") : ""}
                onValueChange={(value) => {
                  if (value !== "") setTheme(value);
                }}
              >
                {THEMES.map((option) => (
                  <ToggleGroupItem key={option.value} value={option.value}>
                    <option.icon aria-hidden="true" />
                    <span>{option.value === "system" ? "System" : option.label}</span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <div className="min-w-[min(100%,16rem)] flex-1 space-y-0.5">
                <p id="motion-label" className="text-sm text-muted-foreground">
                  Motion
                </p>
                <p id="motion-help" className="max-w-[60ch] text-xs text-muted-foreground">
                  Reduced stops the moving backdrop, the pulsing status dots and chart animations, whatever the device is set to. Kept in this
                  browser.
                </p>
              </div>
              <ToggleGroup
                type="single"
                variant="outline"
                spacing={0}
                aria-labelledby="motion-label"
                aria-describedby="motion-help"
                value={motion}
                onValueChange={(value) => {
                  if (value !== "") setMotion(value as Motion);
                }}
              >
                <ToggleGroupItem value="system">
                  <Monitor aria-hidden="true" />
                  <span>As the system</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="reduce">
                  <Pause aria-hidden="true" />
                  <span>Reduced</span>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
        </Panel>

        <Panel title="Data sources" description={status.data ? `Checked ${checkedWhen(status.data.checkedAt)} · every 15 s` : "Checking…"}>
          <div id="sources" className="scroll-mt-20">
            {status.data === undefined && status.isError ? (
              <p className="text-sm text-destructive">The console&apos;s own server didn&apos;t answer: {status.error.message}</p>
            ) : (
              // Drawn at once, each row "checking" until the status arrives, so the panel never changes size.
              <div className="space-y-3">
                {/* Phones: one card per source, the detail (why it's down) in view instead of a cut-off column. */}
                <ul aria-label="Data sources" className="divide-y rounded-lg border sm:hidden">
                  {SOURCES.map(({ key, name, role }) => {
                    const source = status.data?.[key];
                    const h = source === undefined ? "off" : health(source);
                    return (
                      <li key={key} className="space-y-1 px-3 py-2.5 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-medium">{name}</p>
                          <StatusDot health={h} label={source === undefined ? "checking" : h === "ok" ? "connected" : h === "off" ? "not set" : "unreachable"} />
                        </div>
                        <p className="text-xs text-muted-foreground">{role}</p>
                        {source?.detail ? <p className="text-xs [overflow-wrap:anywhere]">{source.detail}</p> : null}
                        <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                          <span className="font-mono [overflow-wrap:anywhere]">{source?.target ?? "—"}</span>
                          {source?.latencyMs != null ? <span className="tabular-nums">answered in {ms(source.latencyMs)}</span> : null}
                        </p>
                      </li>
                    );
                  })}
                </ul>
                <div className="hidden overflow-hidden rounded-lg border sm:block">
                  {/* Fixed layout: the columns keep their widths when the status check answers (BUG-23, a 0.017 layout shift). */}
                  <Table aria-label="Data sources" className="table-fixed">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[25%]">Source</TableHead>
                        <TableHead className="w-[14%]">Status</TableHead>
                        <TableHead className="w-[19%]">Where</TableHead>
                        <TableHead className="w-[12%] text-right">Answered in</TableHead>
                        <TableHead className="w-[30%]">Detail</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {SOURCES.map(({ key, name, role }) => {
                        const source = status.data?.[key];
                        const h = source === undefined ? "off" : health(source);
                        return (
                          <TableRow key={key}>
                            <TableCell className="whitespace-normal">
                              <p className="font-medium">{name}</p>
                              <p className="text-xs text-muted-foreground">{role}</p>
                            </TableCell>
                            <TableCell>
                              <StatusDot health={h} label={source === undefined ? "checking" : h === "ok" ? "connected" : h === "off" ? "not set" : "unreachable"} />
                            </TableCell>
                            <TableCell className="font-mono text-xs break-all whitespace-normal">{source?.target ?? "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">{source === undefined ? "—" : ms(source.latencyMs)}</TableCell>
                            <TableCell className="text-xs whitespace-normal text-muted-foreground">{source?.detail ?? ""}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  Development fixtures:{" "}
                  {status.data === undefined ? (
                    <Badge variant="outline">checking</Badge>
                  ) : status.data.fixtures ? (
                    // Plain warning text, not a pill: it wraps on a phone instead of running off the side.
                    <span className="min-w-0 text-warn">on: the request log and keys show synthetic rows, each labelled</span>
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
          <dl aria-label="Environment variables" className="divide-y rounded-lg border sm:hidden">
            {ENV_VARS.map((row) => (
              <div key={row.name} className="space-y-1 px-3 py-2.5 text-sm">
                <dt className="font-mono text-xs [overflow-wrap:anywhere]">{row.name}</dt>
                <dd>{row.what}</dd>
                <dd className="text-xs text-muted-foreground">When unset: {row.unset}</dd>
              </div>
            ))}
          </dl>
          <div className="hidden overflow-hidden rounded-lg border sm:block">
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
