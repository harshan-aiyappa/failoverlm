"use client";
import { TriangleAlert } from "lucide-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { CopyCommand } from "@/components/console/copy-command";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { DataState } from "@/components/console/data-state";
import { GapNotice } from "@/components/console/gap-notice";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { KeyRow } from "@/lib/contracts";
import { ago, ms, timestamp } from "@/lib/format";
import { createKeyCommand, createKeySchema, keyStatus, listKeysCommand, revokeKeyCommand, revokeTargetSchema, type CreateKeyInput } from "@/lib/key-command";
import { motionReduced } from "@/lib/motion";
import { useApiKeys, useConfig } from "@/lib/queries";

export function KeysView() {
  const keys = useApiKeys();
  const config = useConfig();
  const view = config.data?.state === "ok" ? config.data.data : undefined;
  const routes = view?.routes.map((route) => route.name) ?? [];
  // From the config: whether this gateway checks keys at all, and how long a revoked key can linger.
  const cacheMs = view?.auth?.cacheMs;
  const keysOff = view !== undefined && view.auth === null;
  const [revoke, setRevoke] = useState<string>("");
  return (
    <>
      <PageHeader
        title="API keys"
        lead="A tenant key decides who pays and which routes a caller may use. The gateway keeps only each key's hash; a new key is shown once, when it's made."
      />
      <div className="space-y-4">
        {view !== undefined && keysOff ? (
          // Real config state, so it stays, as a caution: a warn rule and icon, body text in the text colour
          // (amber text on an amber tint was hard to read).
          <div role="note" className="flex gap-3 rounded-lg border border-l-2 border-warn/30 border-l-warn bg-card px-4 py-3 text-sm">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warn" />
            <p>
              Keys are off in this gateway&apos;s config ({view.file} has no auth section): it takes requests without a key, and the tenant comes from the
              x-failoverlm-tenant header. To turn keys on, add <span className="font-mono">&quot;auth&quot;: {"{}"}</span> to the config (with{" "}
              <span className="font-mono">FAILOVERLM_DATABASE_URL</span> set) and restart the gateway.
            </p>
          </div>
        ) : null}
        <Panel title="Keys" source={keys.data?.state === "ok" ? keys.data.source : undefined}>
          <DataState query={keys}>
            {(rows, meta) => (
              <div className="space-y-3">
                {/* The amber Fixture badge already warns: the note is plain text, not another amber box. */}
                {meta.source === "fixture" ? (
                  <p role="note" className="text-xs text-muted-foreground">
                    {meta.note}
                  </p>
                ) : null}
                {/* Fixture rows aren't keys in the store: no Revoke button, which would build a command for a key that doesn't exist. */}
                <KeyTable rows={rows} fetchedAt={meta.fetchedAt} onRevoke={meta.source === "fixture" ? undefined : setRevoke} />
                <GapNotice gap="key-admin" compact />
              </div>
            )}
          </DataState>
        </Panel>
        <div className="grid gap-4 xl:grid-cols-2">
          <Panel
            title="Make a key"
            description={keysOff ? "Builds the command. Keys you make are stored but not checked until the config has an auth section" : "Builds the command to run on the gateway host"}
          >
            <CreateKeyForm routes={routes} />
          </Panel>
          <div className="space-y-4">
            <Panel
              title="Revoke a key"
              description={
                keysOff
                  ? "Keys aren't checked in this config, so revoking changes nothing until auth is on"
                  : cacheMs === undefined
                    ? "Gateways stop accepting it within their key cache time (auth.cacheMs)"
                    : `Gateways stop accepting it within ${ms(cacheMs)} (auth.cacheMs)`
              }
            >
              <RevokeForm key={revoke} prefill={revoke} />
            </Panel>
            <Panel title="List keys" description="Prefixes, tenants, routes, limits; never the keys">
              <CopyCommand command={listKeysCommand()} label="Command to list keys" />
            </Panel>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Run these in the gateway&apos;s folder with <span className="font-mono">FAILOVERLM_DATABASE_URL</span> set (as in .env.example). The console never holds a key,
          a hash or a database connection.
        </p>
      </div>
    </>
  );
}

const col = columnsFor<KeyRow>();
const STATUS_STYLE = {
  active: "border-good/40 text-good",
  revoked: "text-muted-foreground",
  expired: "border-warn/40 text-warn",
} as const;

/** Ages are measured from when the list was read (fetchedAt), so the server's HTML and the browser agree on them. */
function KeyTable({ rows, fetchedAt, onRevoke }: { rows: KeyRow[]; fetchedAt: string; onRevoke?: (prefix: string) => void }) {
  const now = Date.parse(fetchedAt);
  const columns = useMemo(
    () => [
      col.accessor("prefix", { header: "Key", cell: (info) => <span className="font-mono text-[13px] whitespace-nowrap">{info.getValue()}…</span> }),
      col.accessor((row) => keyStatus(row, now), {
        id: "status",
        header: "Status",
        cell: (info) => (
          <Badge variant="outline" className={STATUS_STYLE[info.getValue()]}>
            {info.getValue()}
          </Badge>
        ),
      }),
      col.accessor("tenant", { header: "Tenant", cell: (info) => <span className="font-mono text-[13px]">{info.getValue()}</span> }),
      col.accessor((row) => (row.routes === null ? "every route" : row.routes.join(", ")), { id: "routes", header: "Routes" }),
      col.accessor((row) => row.ratePerMinute ?? 0, {
        id: "rate",
        header: "Limit",
        cell: (info) => (info.row.original.ratePerMinute === null ? <span className="text-muted-foreground">none</span> : `${info.row.original.ratePerMinute}/min`),
        meta: { className: "tabular-nums whitespace-nowrap" },
        enableGlobalFilter: false,
      }),
      col.accessor((row) => row.label ?? "", { id: "label", header: "Label" }),
      col.accessor("createdAt", {
        header: "Made",
        cell: (info) => <time dateTime={info.getValue()} title={timestamp(info.getValue())}>{ago(info.getValue(), now)}</time>,
        meta: { className: "whitespace-nowrap" },
        enableGlobalFilter: false,
      }),
      ...(onRevoke === undefined
        ? []
        : [
            col.display({
              id: "actions",
              header: () => <span className="sr-only">Actions</span>,
              cell: (info) =>
                info.row.original.revokedAt === null ? (
                  <Button variant="ghost" size="sm" onClick={() => onRevoke(info.row.original.prefix)} aria-label={`Revoke ${info.row.original.prefix}`}>
                    Revoke…
                  </Button>
                ) : null,
            }),
          ]),
    ],
    [now, onRevoke],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      label="Keys"
      noun={["key", "keys"]}
      searchLabel="Search keys"
      initialSort={[{ id: "createdAt", desc: true }]}
      empty="No keys yet. Make one below."
      stacked={(row) => <KeyItem row={row} now={now} onRevoke={onRevoke} />}
    />
  );
}

/** One key on a phone: status and prefix first, then what it may do, with the action in view. */
function KeyItem({ row, now, onRevoke }: { row: KeyRow; now: number; onRevoke?: (prefix: string) => void }) {
  const status = keyStatus(row, now);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <Badge variant="outline" className={STATUS_STYLE[status]}>
            {status}
          </Badge>
          <span className="truncate font-mono text-[13px]">{row.prefix}…</span>
        </span>
        {onRevoke !== undefined && row.revokedAt === null ? (
          <Button variant="ghost" size="sm" onClick={() => onRevoke(row.prefix)} aria-label={`Revoke ${row.prefix}`}>
            Revoke…
          </Button>
        ) : null}
      </div>
      <p className="text-xs [overflow-wrap:anywhere]">
        <span className="font-mono">{row.tenant}</span> <span className="text-muted-foreground">· {row.routes === null ? "every route" : row.routes.join(", ")}</span>
      </p>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>{row.ratePerMinute === null ? "no limit" : `${row.ratePerMinute}/min`}</span>
        {row.label ? <span>{row.label}</span> : null}
        <span>
          made <time dateTime={row.createdAt}>{ago(row.createdAt, now)}</time>
        </span>
      </p>
    </div>
  );
}

const EMPTY: CreateKeyInput = { tenant: "", routes: [], rate: "", label: "", expires: "" };

function CreateKeyForm({ routes }: { routes: string[] }) {
  const schema = useMemo(() => createKeySchema(routes), [routes]);
  const form = useForm<CreateKeyInput>({ resolver: zodResolver(schema), defaultValues: EMPTY, mode: "onTouched" });
  const values = useWatch({ control: form.control });
  const parsed = schema.safeParse({ ...EMPTY, ...values });
  const errors = form.formState.errors;
  return (
    <form noValidate onSubmit={(event) => event.preventDefault()} className="space-y-4">
      <FieldGroup className="gap-4">
        <Field data-invalid={errors.tenant !== undefined || undefined}>
          <FieldLabel htmlFor="key-tenant">Tenant</FieldLabel>
          <Input id="key-tenant" autoComplete="off" spellCheck={false} placeholder="e.g. acme" aria-invalid={errors.tenant !== undefined} {...form.register("tenant")} />
          <FieldDescription>Who pays for this key&apos;s requests. A header can&apos;t change it.</FieldDescription>
          <FieldError errors={[errors.tenant]} />
        </Field>
        <Field>
          <FieldLabel id="key-routes-label">Routes</FieldLabel>
          <Controller
            control={form.control}
            name="routes"
            render={({ field }) => (
              <ToggleGroup type="multiple" variant="outline" aria-labelledby="key-routes-label" value={field.value} onValueChange={field.onChange} className="flex-wrap justify-start">
                {routes.map((route) => (
                  <ToggleGroupItem key={route} value={route} className="font-mono text-[13px]">
                    {route}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          />
          <FieldDescription>None picked: the key may use every route.</FieldDescription>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={errors.rate !== undefined || undefined}>
            <FieldLabel htmlFor="key-rate">Requests a minute</FieldLabel>
            <Input id="key-rate" inputMode="numeric" placeholder="no limit" aria-invalid={errors.rate !== undefined} {...form.register("rate")} />
            <FieldError errors={[errors.rate]} />
          </Field>
          <Field data-invalid={errors.expires !== undefined || undefined}>
            <FieldLabel htmlFor="key-expires">Expires (UTC)</FieldLabel>
            <Input id="key-expires" type="date" aria-invalid={errors.expires !== undefined} {...form.register("expires")} />
            <FieldError errors={[errors.expires]} />
          </Field>
        </div>
        <Field data-invalid={errors.label !== undefined || undefined}>
          <FieldLabel htmlFor="key-label">Label</FieldLabel>
          <Input id="key-label" autoComplete="off" placeholder="e.g. support app" aria-invalid={errors.label !== undefined} {...form.register("label")} />
          <FieldDescription>For people: where the key is used.</FieldDescription>
          <FieldError errors={[errors.label]} />
        </Field>
      </FieldGroup>
      {/* Not a live region around the command, which re-read it on every keystroke: one short line
          that changes only when the command appears or goes. */}
      <p role="status" className="sr-only">
        {parsed.success ? "The command is ready, below." : ""}
      </p>
      {parsed.success ? (
        <div className="space-y-2">
          <CopyCommand command={createKeyCommand(parsed.data)} label="Command to make the key" />
          {/* What happens next: the CLI's own rotation steps (scripts/keys.ts). */}
          <p className="text-xs text-muted-foreground">
            The CLI prints the key once. Give it to the caller as <span className="font-mono">Authorization: Bearer flm_live_…</span>; nobody can show it again. To
            rotate, make the new key, move the caller to it, then revoke the old one.
          </p>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-2.5 text-sm text-muted-foreground">Name a tenant (and fix anything marked) to get the command.</p>
      )}
      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={() => form.reset(EMPTY)}>
          Clear
        </Button>
      </div>
    </form>
  );
}

function RevokeForm({ prefill }: { prefill: string }) {
  const [value, setValue] = useState(prefill);
  // Judged once the field is left (or arrives filled in), not on every key: "flm_live_Ab" mid-typing isn't an error yet.
  const [judged, setJudged] = useState(prefill !== "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (prefill === "") return;
    input.current?.focus();
    input.current?.scrollIntoView({ block: "center", behavior: motionReduced() ? "auto" : "smooth" });
  }, [prefill]);
  const parsed = revokeTargetSchema.safeParse(value);
  const showError = judged && value.trim() !== "" && !parsed.success;
  return (
    <div className="space-y-3">
      <Field data-invalid={showError || undefined}>
        <FieldLabel htmlFor="revoke-target">Key prefix or id</FieldLabel>
        <Input
          ref={input}
          id="revoke-target"
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. flm_live_AbC12xYz"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => setJudged(true)}
          aria-invalid={showError}
          className="font-mono"
        />
        {showError ? <FieldError>{parsed.error.issues[0]?.message}</FieldError> : null}
      </Field>
      {parsed.success ? <CopyCommand command={revokeKeyCommand(parsed.data)} label="Command to revoke the key" /> : null}
    </div>
  );
}
