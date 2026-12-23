"use client";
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
  const [revoke, setRevoke] = useState<string>("");
  return (
    <>
      <PageHeader
        title="API keys"
        lead="A tenant key decides who pays and which routes a caller may use. The gateway keeps only each key's hash; a new key is shown once, when it's made."
      />
      <div className="space-y-4">
        {view !== undefined && view.auth === null ? (
          <p role="note" className="rounded-lg border border-warn/40 bg-warn-tint px-4 py-3 text-sm text-warn">
            Keys are off in this gateway&apos;s config ({view.file} has no auth section): it takes requests without a key, and the tenant comes from the
            x-failoverlm-tenant header. Add an auth section to turn keys on.
          </p>
        ) : null}
        <Panel title="Keys" source={keys.data?.state === "ok" ? keys.data.source : undefined}>
          <DataState query={keys}>
            {(rows, meta) => (
              <div className="space-y-3">
                {meta.source === "fixture" ? (
                  <p role="note" className="rounded-md border border-warn/40 bg-warn-tint px-3 py-2 text-xs text-warn">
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
          <Panel title="Make a key" description="Builds the command to run on the gateway host">
            <CreateKeyForm routes={routes} />
          </Panel>
          <div className="space-y-4">
            <Panel
              title="Revoke a key"
              description={cacheMs === undefined ? "Gateways stop accepting it within their key cache time (auth.cacheMs)" : `Gateways stop accepting it within ${ms(cacheMs)} (auth.cacheMs)`}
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
  return <DataTable columns={columns} data={rows} label="Keys" searchLabel="Search keys" initialSort={[{ id: "createdAt", desc: true }]} />;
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
          <Input id="key-tenant" autoComplete="off" spellCheck={false} placeholder="acme" aria-invalid={errors.tenant !== undefined} {...form.register("tenant")} />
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
          <Input id="key-label" autoComplete="off" placeholder="support app" aria-invalid={errors.label !== undefined} {...form.register("label")} />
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
        <CopyCommand command={createKeyCommand(parsed.data)} label="Command to make the key" />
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
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (prefill === "") return;
    input.current?.focus();
    input.current?.scrollIntoView({ block: "center", behavior: motionReduced() ? "auto" : "smooth" });
  }, [prefill]);
  const parsed = revokeTargetSchema.safeParse(value);
  const showError = value.trim() !== "" && !parsed.success;
  return (
    <div className="space-y-3">
      <Field data-invalid={showError || undefined}>
        <FieldLabel htmlFor="revoke-target">Key prefix or id</FieldLabel>
        <Input
          ref={input}
          id="revoke-target"
          autoComplete="off"
          spellCheck={false}
          placeholder="flm_live_AbC12xYz"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-invalid={showError}
          className="font-mono"
        />
        {showError ? <FieldError>{parsed.error.issues[0]?.message}</FieldError> : null}
      </Field>
      {parsed.success ? <CopyCommand command={revokeKeyCommand(parsed.data)} label="Command to revoke the key" /> : null}
    </div>
  );
}
