"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { cn } from "cn";
import { ChevronDown, CircleStop, Send, Trash2, Zap } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { DataState, NotConnected } from "@/components/console/data-state";
import { EmptyPlot } from "@/components/console/empty-plot";
import { PageHeader } from "@/components/console/page-header";
import { Panel } from "@/components/console/panel";
import { SwitchGlyph } from "@/components/console/route-chain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { BREAK_MODES, KEY_PATTERN, PAYER_NAME, type ConfigView, type RouteView } from "@/lib/contracts";
import { count } from "@/lib/format";
import { motionReduced } from "@/lib/motion";
import { humanReason } from "@/lib/playground";
import { useConfig, useStatus } from "@/lib/queries";
import { useConsoleStore, type PlaygroundEvent, type PlaygroundRun } from "@/lib/store";
import { useRunner, type SendInput } from "./use-runner";

const payer = z.string().trim().refine((value) => value === "" || PAYER_NAME.test(value), "Lower-case letters, digits, _ and -");
const formSchema = z.object({
  route: z.string().min(1, "Pick a route"),
  prompt: z.string().trim().min(1, "Write a message to send").max(8_000, "Keep it under 8,000 characters"),
  system: z.string().max(4_000, "Keep it under 4,000 characters"),
  maxTokens: z.number({ error: "A whole number, 1 to 4,096" }).int("A whole number, 1 to 4,096").min(1, "A whole number, 1 to 4,096").max(4_096, "A whole number, 1 to 4,096"),
  tenant: payer,
  feature: payer,
  key: z.string().trim().refine((value) => value === "" || KEY_PATTERN.test(value), "That isn't a whole key: a key is flm_live_ and 43 more characters"),
});

const MODE_LABEL: Record<(typeof BREAK_MODES)[number], string> = {
  none: "Don't break (disarm)",
  stall: "Go quiet (stall)",
  "error-event": "Send an error event",
  "end-early": "End the stream early",
  reset: "Drop the connection",
};

export function PlaygroundView({ stackSet = false }: { stackSet?: boolean }) {
  const config = useConfig();
  const status = useStatus();
  const { send, stop, activeId } = useRunner();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [armed, setArmed] = useState<Armed | null>(null);
  // The route picked in the request form, so the break panel can aim at the target that answers first.
  const [route, setRoute] = useState<string | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const gatewayDown = status.data !== undefined && !status.data.gateway.reachable;
  // Until the first status check answers, go by whether a stack is set; after it, by whether it answers.
  const stackReady = status.data === undefined ? stackSet : status.data.localStack.reachable;

  return (
    <>
      <PageHeader
        title="Failover playground"
        lead="Send a real request through the gateway and watch it stream. With the local test stack, break the next answer on purpose and see the next model carry on from where it stopped."
      />
      {gatewayDown ? (
        <div className="mb-4">
          <NotConnected reason={`The gateway at ${status.data?.gateway.target ?? "its address"} isn't answering`} howToConnect="Start it (npm run gateway, or npm run stack in web/ for the local test stack), or set FAILOVERLM_GATEWAY_URL." />
        </div>
      ) : null}
      {/* One grid, in the order of the task: break the next answer, send, watch the answer. On a phone the
          answer is right under Send; from lg the answer column sits beside the break and request panels. */}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] xl:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        {stackReady ? (
          <Panel title="Break the next answer" source="local-stack" description="The fake provider breaks one answer from one model, once" className="lg:col-start-1 lg:row-start-1">
            <DataState query={config}>
              {(c) => {
                const name = route ?? c.routes[0]?.name ?? "";
                // Keyed by route: a new route aims the break at its own first target again.
                return <BreakForm key={name} models={fakeModels(c)} route={c.routes.find((r) => r.name === name)} onArmed={setArmed} />;
              }}
            </DataState>
          </Panel>
        ) : (
          <p className="rounded-lg border border-dashed px-3 py-2.5 text-xs text-muted-foreground lg:col-start-1 lg:row-start-1">
            To break answers on purpose, run the local test stack (npm run stack in web/) and set FAILOVERLM_LOCAL_STACK_URL. Real providers are never broken from here.
          </p>
        )}
        <Panel title="Request" description="Sent as one streaming chat completion" className="lg:col-start-1 lg:row-start-2">
          <DataState query={config}>
            {(c) =>
              c.routes.length === 0 ? (
                <p className="text-sm text-muted-foreground">The config has no routes to send to.</p>
              ) : (
                <RunForm
                  routes={c.routes.map((route) => route.name)}
                  keysOn={c.auth !== null}
                  streaming={activeId !== null}
                  armed={armed?.label ?? null}
                  onRouteChange={setRoute}
                  onStop={stop}
                  onSend={(input) => {
                    // The break is used up only if the armed model is called: sure when it's the route's first
                    // target. Otherwise it may still be waiting, so the armed line stays.
                    if (armed !== null && c.routes.find((r) => r.name === input.route)?.targets[0]?.model === armed.model) setArmed(null);
                    void send(input).then(setSelectedId);
                    // On a phone the answer is below the form: bring its top into view, so the streamed text has the
                    // screen below it. From lg the answer is beside the form, so the page stays put.
                    if (!window.matchMedia("(min-width: 64rem)").matches) requestAnimationFrame(() => answerRef.current?.scrollIntoView({ block: "start", behavior: motionReduced() ? "auto" : "smooth" }));
                  }}
                />
              )
            }
          </DataState>
        </Panel>
        <AnswerColumn selectedId={selectedId} onSelect={setSelectedId} streaming={activeId !== null} answerRef={answerRef} />
      </div>
    </>
  );
}

/**
 * The answer, its timeline and the tab's runs: the only part of the page that reads the runs, so a
 * streamed token re-renders this column and not the break panel or the request form.
 */
function AnswerColumn({
  selectedId,
  onSelect,
  streaming,
  answerRef,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  streaming: boolean;
  answerRef: RefObject<HTMLDivElement | null>;
}) {
  const runs = useConsoleStore((state) => state.runs);
  const clearRuns = useConsoleStore((state) => state.clearRuns);
  const selected = runs.find((run) => run.id === selectedId) ?? runs[0];
  return (
    <div className="min-w-0 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
      {/* One short line for screen readers when something worth hearing happens, not every word. In the
          page before the first run (a region that arrives already speaking is often not read), and about
          the newest run only, so picking an old run from the list doesn't repeat its ending. */}
      <p className="sr-only" aria-live="polite">
        {runs[0] ? announcement(runs[0]) : ""}
      </p>
      <div ref={answerRef} className="scroll-mt-20">
        <Panel title="Answer" description={selected ? `Route ${selected.route}` : "Nothing sent yet"} actions={selected ? <RunStatus run={selected} /> : undefined}>
          {selected ? <Answer run={selected} /> : <EmptyAnswer />}
        </Panel>
      </div>
      {selected ? (
        <Panel title="What happened" description="Times from the moment it was sent">
          <Timeline events={selected.events} />
        </Panel>
      ) : null}
      {runs.length > 0 ? (
        <Panel
          title="Runs in this tab"
          description="Kept until the tab closes; never saved"
          actions={
            <Button variant="ghost" size="sm" onClick={clearRuns} disabled={streaming}>
              <Trash2 aria-hidden="true" /> Clear
            </Button>
          }
        >
          <ul className="divide-y rounded-lg border">
            {runs.map((run) => (
              <HistoryRow key={run.id} run={run} current={run.id === selected?.id} onSelect={onSelect} />
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

/** Models served by a local provider (the fake): the only ones the control port can break. */
function fakeModels(config: ConfigView): string[] {
  const local = new Set(config.providers.filter((p) => p.local).map((p) => p.name));
  const models = config.routes.flatMap((route) => route.targets.filter((t) => local.has(t.provider)).map((t) => t.model));
  return [...new Set(models)];
}

type FormValues = z.infer<typeof formSchema>;

function RunForm({
  routes,
  keysOn,
  streaming,
  armed,
  onRouteChange,
  onSend,
  onStop,
}: {
  routes: string[];
  /** The config has an auth section: every request needs a key, so the Key field isn't tucked away. */
  keysOn: boolean;
  streaming: boolean;
  /** What the break panel armed, said next to Send, where the request that meets it is sent. */
  armed: string | null;
  onRouteChange: (route: string) => void;
  onSend: (input: SendInput) => void;
  onStop: () => void;
}) {
  const defaults = useMemo<FormValues>(
    () => ({ route: routes[0] ?? "", prompt: "Explain in three sentences what a gateway does when a model stops mid-answer.", system: "", maxTokens: 256, tenant: "", feature: "", key: "" }),
    [routes],
  );
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: defaults, mode: "onTouched" });
  const errors = form.formState.errors;
  const route = useWatch({ control: form.control, name: "route" });
  useEffect(() => onRouteChange(route), [route, onRouteChange]);
  const moreHasError = Boolean(errors.system || errors.maxTokens || errors.tenant || errors.feature || (errors.key && !keysOn));
  const [more, setMore] = useState(false);
  // Send stays focusable while a stream runs (aria-disabled, not disabled), so focus isn't dropped to the
  // page. If Send had focus, it moves to Stop when the stream starts, and back to Send when Stop goes.
  const sendRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const stopHadFocus = useRef(false);
  useEffect(() => {
    if (streaming) {
      if (document.activeElement === sendRef.current) stopRef.current?.focus();
    } else if (stopHadFocus.current) {
      stopHadFocus.current = false;
      if (document.activeElement === null || document.activeElement === document.body) sendRef.current?.focus();
    }
  }, [streaming]);
  const submit = form.handleSubmit((values) => onSend(values));
  const keyField = (
    <Field data-invalid={errors.key !== undefined || undefined}>
      <FieldLabel htmlFor="pg-key">Key</FieldLabel>
      <Input id="pg-key" type="password" autoComplete="off" spellCheck={false} placeholder="flm_live_…" aria-invalid={errors.key !== undefined} {...form.register("key")} />
      <FieldDescription>
        {keysOn
          ? "This gateway checks keys: paste a tenant key. It stays in this tab's memory and goes only with your requests; nothing stores it."
          : "This gateway doesn't check keys (no auth section), so leave it empty."}
      </FieldDescription>
      <FieldError errors={[errors.key]} />
    </Field>
  );
  return (
    <form
      noValidate
      onSubmit={(event) => {
        if (streaming) {
          event.preventDefault();
          return;
        }
        void submit(event);
      }}
      className="space-y-4"
    >
      <FieldGroup className="gap-4">
        <Field data-invalid={errors.route !== undefined || undefined}>
          <FieldLabel htmlFor="pg-route">Route</FieldLabel>
          <Controller
            control={form.control}
            name="route"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="pg-route" className="w-full font-mono text-[13px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {routes.map((route) => (
                    <SelectItem key={route} value={route} className="font-mono text-[13px]">
                      {route}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          <FieldError errors={[errors.route]} />
        </Field>
        <Field data-invalid={errors.prompt !== undefined || undefined}>
          <FieldLabel htmlFor="pg-prompt">Message</FieldLabel>
          <Textarea
            id="pg-prompt"
            rows={4}
            className="min-h-24 resize-y"
            aria-invalid={errors.prompt !== undefined}
            aria-keyshortcuts="Meta+Enter Control+Enter"
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                // While a stream runs, a second send would abort it.
                if (!streaming) void submit();
              }
            }}
            {...form.register("prompt")}
          />
          <FieldDescription>⌘/Ctrl + Enter sends.</FieldDescription>
          <FieldError errors={[errors.prompt]} />
        </Field>
        {keysOn ? keyField : null}
      </FieldGroup>
      <Collapsible open={more || moreHasError} onOpenChange={setMore}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="group -ml-2">
            <ChevronDown aria-hidden="true" className="transition-transform duration-(--duration-fast) group-data-[state=open]:rotate-180" />
            More options
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          <FieldGroup className="gap-4">
            <Field data-invalid={errors.system !== undefined || undefined}>
              <FieldLabel htmlFor="pg-system">System message</FieldLabel>
              <Textarea id="pg-system" rows={2} className="min-h-16" aria-invalid={errors.system !== undefined} {...form.register("system")} />
              <FieldError errors={[errors.system]} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field data-invalid={errors.maxTokens !== undefined || undefined}>
                <FieldLabel htmlFor="pg-max">Max tokens</FieldLabel>
                <Input id="pg-max" type="number" inputMode="numeric" min={1} max={4096} aria-invalid={errors.maxTokens !== undefined} {...form.register("maxTokens", { valueAsNumber: true })} />
                <FieldError errors={[errors.maxTokens]} />
              </Field>
              <Field data-invalid={errors.tenant !== undefined || undefined}>
                <FieldLabel htmlFor="pg-tenant">Tenant</FieldLabel>
                <Input id="pg-tenant" autoComplete="off" spellCheck={false} placeholder="default" aria-invalid={errors.tenant !== undefined} {...form.register("tenant")} />
                {/* With a key the gateway takes the tenant from the key, and refuses a different one (403). */}
                {keysOn ? <FieldDescription>Leave empty with a key: the key decides the tenant.</FieldDescription> : null}
                <FieldError errors={[errors.tenant]} />
              </Field>
            </div>
            <Field data-invalid={errors.feature !== undefined || undefined}>
              <FieldLabel htmlFor="pg-feature">Feature</FieldLabel>
              <Input id="pg-feature" autoComplete="off" spellCheck={false} placeholder="unspecified" aria-invalid={errors.feature !== undefined} {...form.register("feature")} />
              <FieldError errors={[errors.feature]} />
            </Field>
            {keysOn ? null : keyField}
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* Always in the page, so a change is announced; empty until a break is armed. */}
        <p aria-live="polite" className="mr-auto min-w-0 text-xs text-failover">
          {armed}
        </p>
        {streaming ? (
          <Button
            ref={stopRef}
            type="button"
            variant="outline"
            onClick={onStop}
            onFocus={() => (stopHadFocus.current = true)}
            onBlur={() => (stopHadFocus.current = false)}
          >
            <CircleStop aria-hidden="true" /> Stop
          </Button>
        ) : null}
        <Button ref={sendRef} type="submit" aria-disabled={streaming || undefined} className="aria-disabled:pointer-events-none aria-disabled:opacity-50">
          {streaming ? <Spinner aria-hidden="true" /> : <Send aria-hidden="true" />}
          {streaming ? "Streaming…" : "Send"}
        </Button>
      </div>
    </form>
  );
}

interface Armed {
  model: string;
  label: string;
}

/**
 * Whether a break on `model` can fire on `route`: only the first target answers unless it breaks, so a
 * break on a later one waits, and one on a model the route never calls doesn't fire there at all.
 */
export function breakWarning(route: RouteView | undefined, model: string): string | null {
  if (route === undefined) return null;
  if (route.tiers !== null) return `${route.name} picks ${route.tiers.fast} or ${route.tiers.strong} per request, so this break fires only when the picked route sends to ${model}.`;
  const index = route.targets.findIndex((target) => target.model === model);
  const first = route.targets[0]?.model;
  if (index === 0 || first === undefined) return null;
  if (index < 0) return `${route.name} doesn't send to ${model}, so this break won't fire on ${route.name}.`;
  return index === 1
    ? `${route.name} tries ${first} first; ${model} only answers if ${first} breaks.`
    : `${route.name} tries ${first} first; ${model} only answers if the ${index} targets before it break.`;
}

function BreakForm({ models, route, onArmed }: { models: string[]; route: RouteView | undefined; onArmed: (armed: Armed | null) => void }) {
  // Aimed at the target that answers first on the picked route, when the fake serves it.
  const first = route?.targets[0]?.model;
  const [model, setModel] = useState(first !== undefined && models.includes(first) ? first : (models[0] ?? ""));
  const warning = breakWarning(route, model);
  const [mode, setMode] = useState<(typeof BREAK_MODES)[number]>("stall");
  const [after, setAfter] = useState("12");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const afterNumber = Number(after);
  const afterValid = /^\d+$/.test(after) && afterNumber >= 0 && afterNumber <= 200;
  if (models.length === 0) return <p className="text-sm text-muted-foreground">No route in the config uses a local model.</p>;
  async function arm() {
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch("/api/local-stack/scenario", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, failMode: mode, failAfterTokens: afterNumber }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `the console answered ${response.status}`);
      const label = mode === "none" ? `Disarmed: ${model} answers normally next` : `Armed: ${model}'s next answer will ${MODE_LABEL[mode].toLowerCase()} after ${afterNumber} tokens`;
      // Said once, by the line next to Send; no toast repeating it.
      onArmed({ model, label });
    } catch (error) {
      // Inline, not a toast that's gone in 4 s.
      setFailure(`Couldn't arm the break: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="brk-model">Model</FieldLabel>
          <Select value={model} onValueChange={setModel}>
            <SelectTrigger id="brk-model" className="w-full font-mono text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {models.map((m) => (
                <SelectItem key={m} value={m} className="font-mono text-[13px]">
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={!afterValid || undefined}>
          <FieldLabel htmlFor="brk-after">After tokens</FieldLabel>
          <Input id="brk-after" inputMode="numeric" value={after} onChange={(event) => setAfter(event.target.value)} aria-invalid={!afterValid} disabled={mode === "none"} />
          {!afterValid ? <FieldError>A whole number, 0 to 200</FieldError> : null}
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="brk-mode">How it breaks</FieldLabel>
        <Select value={mode} onValueChange={(value) => setMode(value as (typeof BREAK_MODES)[number])}>
          <SelectTrigger id="brk-mode" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BREAK_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {MODE_LABEL[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {/* Announced when the pick changes: the break would wait, or never fire on this route. */}
      <p aria-live="polite" className="text-xs text-warn empty:sr-only">
        {warning}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {failure ? (
          <p role="alert" className="w-full text-xs text-bad">
            {failure}
          </p>
        ) : null}
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page while it arms (as Send). */}
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            if (!busy && afterValid) void arm();
          }}
          aria-disabled={busy || !afterValid || undefined}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          {busy ? <Spinner aria-hidden="true" /> : <Zap aria-hidden="true" />}
          {mode === "none" ? "Disarm" : "Break it"}
        </Button>
      </div>
    </div>
  );
}

const STATUS: Record<PlaygroundRun["status"], { label: string; className: string }> = {
  // Primary, not signal: signal is a decoration colour and, as text, under 4.5:1 on a light card.
  streaming: { label: "streaming", className: "border-primary/40 text-primary" },
  done: { label: "answered", className: "border-good/40 text-good" },
  failed: { label: "failed", className: "border-bad/40 text-bad" },
  stopped: { label: "stopped", className: "" },
};

function RunStatus({ run }: { run: PlaygroundRun }) {
  const s = STATUS[run.status];
  return (
    <Badge variant="outline" className={cn("gap-1.5", s.className)}>
      {run.status === "streaming" ? <Spinner aria-hidden="true" className="size-3" /> : null}
      {s.label}
    </Badge>
  );
}

function EmptyAnswer() {
  return (
    <EmptyPlot className="h-40">
      <p>Send a message to see the answer stream here.</p>
      <p className="mt-1 text-xs">A failover shows as a violet mark where the next model took over.</p>
    </EmptyPlot>
  );
}

function Answer({ run }: { run: PlaygroundRun }) {
  const models = run.segments.map((segment) => segment.model);
  const failovers = run.events.filter((event) => event.kind === "failover").length;
  return (
    <div className="space-y-3">
      {models.length > 0 ? (
        <p className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
          {models.map((model, index) => (
            <span key={`${model}-${index}`} className="inline-flex items-center gap-1.5">
              {index > 0 ? <SwitchGlyph className="h-3 w-5" /> : null}
              <span className={cn("rounded px-1.5 py-0.5", index > 0 ? "bg-failover-tint text-failover" : "bg-muted")}>{model}</span>
            </span>
          ))}
        </p>
      ) : null}
      <div className="relative min-h-32 rounded-lg border bg-background/60 p-3 text-[15px] leading-relaxed">
        {/* A ring that fades once on each hand-over: keyed on the count, so the next one replays it. */}
        {run.segments.length > 1 ? (
          <span key={run.segments.length} aria-hidden="true" className="pointer-events-none absolute inset-0 animate-ring-fade rounded-lg ring-1 ring-failover" />
        ) : null}
        {run.text === "" ? (
          <p className="text-sm text-muted-foreground">{run.status === "streaming" ? "Waiting for the first words…" : "No text came back."}</p>
        ) : (
          <p className="whitespace-pre-wrap break-words">
            {run.segments.map((segment, index) => {
              const end = run.segments[index + 1]?.from ?? run.text.length;
              return (
                <span key={`${segment.model}-${segment.from}`}>
                  {segment.handover ? (
                    // The switch glyph draws in left to right, as the answer crosses to the next model.
                    <span
                      data-handover
                      className="mx-1 inline-flex animate-draw-in items-center gap-1 rounded bg-failover-tint px-1.5 align-[0.1em] font-mono text-[11px] leading-5 text-failover"
                      title={`${segment.handover.from} ${humanReason(segment.handover.reason)}; ${segment.handover.to} carried on (${segment.handover.method}) after ${segment.handover.seenChars} characters`}
                    >
                      <SwitchGlyph className="h-3 w-5" />
                      {segment.model}
                      <span className="sr-only">
                        : {segment.handover.from} {humanReason(segment.handover.reason)}, and {segment.handover.to} carried on from here.
                      </span>
                    </span>
                  ) : null}
                  {run.text.slice(segment.from, end)}
                </span>
              );
            })}
            {/* The caret turns violet after a hand-over: cyan stops, violet carries on, as in the backdrop. */}
            {run.status === "streaming" ? (
              <span
                aria-hidden="true"
                data-caret
                className={cn("ml-0.5 inline-block h-[1.1em] w-[2px] translate-y-[0.2em] animate-pulse motion-reduce:animate-none", run.segments.length > 1 ? "bg-failover" : "bg-signal")}
              />
            ) : null}
          </p>
        )}
      </div>
      {run.error ? (
        // Not role="alert": the column's live region already announces the failure once.
        <p className="rounded-md border border-bad/40 bg-bad-tint px-3 py-2 text-sm text-bad">{run.error}</p>
      ) : null}
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        {run.usage ? (
          <div className="flex gap-1">
            <dt>Tokens</dt>
            <dd className="text-foreground tabular-nums">
              {count(run.usage.input)} in, {count(run.usage.output)} out{run.usage.estimated ? " (estimated)" : ""}
            </dd>
          </div>
        ) : null}
        {run.tier ? (
          <div className="flex min-w-0 gap-1">
            <dt>Tier</dt>
            <dd className="text-foreground">
              {run.tier.tier} · <span className="font-mono">{run.tier.route}</span>
            </dd>
          </div>
        ) : null}
        <div className="flex gap-1">
          <dt>Failovers</dt>
          <dd className="text-foreground tabular-nums">{failovers}</dd>
        </div>
        {run.httpStatus !== null ? (
          <div className="flex gap-1">
            <dt>HTTP</dt>
            <dd className="text-foreground tabular-nums">{run.httpStatus}</dd>
          </div>
        ) : null}
        {run.requestId ? (
          <div className="flex min-w-0 gap-1">
            <dt>Request</dt>
            <dd className="truncate font-mono text-foreground">{run.requestId}</dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}

/** What the live region says about a run: its ending, else its latest failover, else that it's on its way. */
function announcement(run: PlaygroundRun): string {
  if (run.status === "done") return "Answer complete.";
  // The only place a failure is announced: the toast that also said it is gone.
  if (run.status === "failed") return `Failed. ${run.error ?? ""}`;
  if (run.status === "stopped") return "Stopped.";
  const lastFailover = run.events.findLast((event) => event.kind === "failover");
  return lastFailover ? `${lastFailover.label}. Another model took over.` : `Sending to ${run.route}…`;
}

const DOT: Record<PlaygroundEvent["kind"], string> = {
  sent: "bg-muted-foreground",
  "first-token": "bg-signal",
  failover: "bg-failover",
  finished: "bg-good",
  error: "bg-bad",
  stopped: "bg-muted-foreground",
};

/** Memoised: tokens change the run's text, not its events, so the timeline stays put while text streams. */
const Timeline = memo(function Timeline({ events }: { events: PlaygroundEvent[] }) {
  return (
    <ol className="relative space-y-3 pl-5 before:absolute before:top-1.5 before:bottom-1.5 before:left-[5px] before:w-px before:bg-border">
      {events.map((event, index) => (
        <li key={`${event.kind}-${event.at}-${index}`} className="relative animate-step-in text-sm">
          <span aria-hidden="true" className={cn("absolute top-1.5 -left-5 size-[11px] rounded-full border-2 border-card", DOT[event.kind])} />
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn("font-medium", event.kind === "failover" && "text-failover", event.kind === "error" && "text-bad")}>{event.label}</span>
            <span className="text-xs text-muted-foreground tabular-nums">+{(event.at / 1000).toFixed(2)} s</span>
          </p>
          {event.detail ? <p className="text-xs text-muted-foreground">{event.detail}</p> : null}
        </li>
      ))}
    </ol>
  );
});

/** One past run. Memoised: a token changes only the run being streamed, so the others keep their rows. */
const HistoryRow = memo(function HistoryRow({ run, current, onSelect }: { run: PlaygroundRun; current: boolean; onSelect: (id: string) => void }) {
  const failovers = run.events.filter((event) => event.kind === "failover").length;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(run.id)}
        aria-current={current || undefined}
        className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-muted"
      >
        <RunStatus run={run} />
        {/* The prompt gets the row's width; the route and failovers wrap under it rather than squeeze it. */}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{run.prompt}</span>
          <span className="flex flex-wrap gap-x-3 font-mono text-xs">
            <span className="text-muted-foreground">{run.route}</span>
            {failovers > 0 ? <span className="text-failover">{failovers} failover{failovers > 1 ? "s" : ""}</span> : null}
          </span>
        </span>
      </button>
    </li>
  );
});
