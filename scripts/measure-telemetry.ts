/**
 * S7: what the gateway's telemetry records for real traffic, checked three
 * ways, and what the three local models cost against what they get right.
 *
 *   docker compose up -d && docker compose --profile observability up -d
 *   npm run measure:telemetry
 *   npm run measure:telemetry -- --limit 5 --models mistral      (a quick look)
 *
 * Starts scripts/gateway.ts as its own process with telemetry, budgets, the
 * ledger and tenant keys on, and sends it:
 *
 * - ticket-triage@3 on every labelled ticket (evals/tickets.jsonl), through one
 *   route per local model in Ollama;
 * - streamed chats on a route whose first target breaks mid-stream (the fake
 *   provider), so failovers, the breaker and fallbacks have something to show;
 * - two requests the gateway refuses (no key; a bad body).
 *
 * Then checks every request against its ledger rows (all metadata there, one
 * trace id per request), its trace in Tempo (found, with the spans expected),
 * the counts in Prometheus, and the logs (a trace id on every request line,
 * no ticket text anywhere). The key is made for the run and revoked after it.
 *
 * Writes docs/measurements/<date>-telemetry.md, <date>-cost-quality.svg and its numbers as .json.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { DATABASE_URL_ENV, VALKEY_URL_ENV } from "../src/config.ts";
import { createPostgresKeyStore } from "../src/security/keys.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import { costQualitySvg } from "./charts/cost-quality.ts";
import type { ModelPoint } from "./charts/cost-quality.ts";
import { wilson } from "./evals/stats.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const { values } = parseArgs({
  options: {
    models: { type: "string", default: "mistral,llama3,deepseek-coder:6.7b" },
    limit: { type: "string" },
    chats: { type: "string", default: "30" },
    otlp: { type: "string", default: "http://127.0.0.1:4318" },
    prometheus: { type: "string", default: "http://127.0.0.1:9095" },
    tempo: { type: "string", default: "http://127.0.0.1:3201" },
    ollama: { type: "string", default: "http://127.0.0.1:11434" },
  },
});

/** The reference price every model is costed at: the budgets example's shadow price. */
const SHADOW = { id: "shadow-0.15-0.60", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };
const PROMPT = "ticket-triage@3";
const TENANT = "measure";
const run = `s7-${Date.now().toString(36)}`;
const models = values.models.split(",").map((model) => ({ model, route: model.split(/[:]/)[0]?.replace(/[^a-z0-9_-]/g, "-") ?? model }));

interface Ticket {
  id: string;
  text: string;
  category: string;
  priority: string;
  wants_refund: boolean;
}
const tickets = (await readFile(`${root}evals/tickets.jsonl`, "utf8"))
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Ticket)
  .slice(0, values.limit === undefined ? undefined : Number(values.limit));

// ---- Preconditions: say what's missing, never print a URL that may hold a password ----

// Default: the docker compose services on loopback, as the other measurements use. The gateway inherits these.
process.env[DATABASE_URL_ENV] ??= "postgres://failoverlm@127.0.0.1:5442/failoverlm";
process.env[VALKEY_URL_ENV] ??= "redis://127.0.0.1:6390";
await reachable(`${values.otlp}/v1/traces`, "the OTLP endpoint (docker compose --profile observability up -d)", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
await reachable(`${values.prometheus}/-/ready`, "Prometheus");
await reachable(`${values.tempo}/ready`, "Tempo");
const installed = ((await (await reachable(`${values.ollama}/api/tags`, "Ollama")).json()) as { models: { name: string }[] }).models.map((entry) => entry.name);
for (const { model } of models) {
  if (!installed.includes(model) && !installed.includes(`${model}:latest`)) fail(`Ollama has no ${model} (ollama pull ${model})`);
}

const cleanups: (() => Promise<unknown>)[] = [];
const databaseUrl = process.env[DATABASE_URL_ENV] ?? "";
const keyStore = createPostgresKeyStore({ url: databaseUrl });
cleanups.push(() => keyStore.close());
const db = new pg.Pool({ connectionString: databaseUrl, max: 2 });
cleanups.push(() => db.end());

try {
  const fake = await startFakeProvider({ defaultScenario: { text: "The quick brown fox jumps over the lazy dog.", continues: true, tokenDelayMs: 5 } });
  cleanups.push(() => fake.close());

  await keyStore.migrate();
  const { key, record } = await keyStore.create({
    tenant: TENANT,
    routes: [...models.map(({ route }) => route), "flaky"],
    label: `S7 telemetry measurement ${run}`,
    expiresAt: new Date(Date.now() + 2 * 3_600_000),
  });
  cleanups.push(() => keyStore.revoke(record.id));

  const dir = await mkdtemp(join(tmpdir(), "failoverlm-telemetry-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "config.json");
  const free = { id: "local-free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
  await writeFile(
    configPath,
    JSON.stringify({
      server: { host: "127.0.0.1", port: 0 },
      providers: {
        ollama: { baseUrl: `${values.ollama}/v1`, firstTokenTimeoutMs: 120_000, tokenGapTimeoutMs: 30_000 },
        fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 2_000 },
      },
      routes: {
        ...Object.fromEntries(
          models.map(({ model, route }) => [route, { maxOutputTokens: 512, deadlineMs: 300_000, localOnly: true, targets: [{ provider: "ollama", model }] }]),
        ),
        flaky: {
          deadlineMs: 30_000,
          targets: [
            { provider: "fake", model: "primary", continuation: "prefill" },
            { provider: "fake", model: "backup", continuation: "prefill" },
          ],
        },
      },
      prices: {
        ...Object.fromEntries(models.map(({ model }) => [`ollama/${model}`, free])),
        "fake/primary": free,
        "fake/backup": free,
      },
      money: { shadowPrice: SHADOW, budgetBasis: "shadow", tenants: { [TENANT]: { dailyMicros: 50_000_000 } } },
      auth: { cacheMs: 5_000 },
    }),
  );

  // ---- The gateway, as its own process, telemetry on ----

  const logLines: string[] = [];
  const child = spawn(process.execPath, [fileURLToPath(new URL("gateway.ts", import.meta.url)), "--config", configPath], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: values.otlp, OTEL_RESOURCE_ATTRIBUTES: `service.instance.id=${run}` },
  });
  cleanups.push(async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await once(child, "exit");
  });
  const gatewayUrl = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      logLines.push(line);
      try {
        const entry = JSON.parse(line) as { event?: string; url?: string };
        if (entry.event === "listening" && typeof entry.url === "string") resolve(entry.url);
      } catch {
        // not a log line
      }
    });
    child.once("exit", (code) => reject(new Error(`the gateway exited (code ${code}) before listening`)));
  });

  const headers = (feature: string, requestId: string) => ({
    "content-type": "application/json",
    authorization: `Bearer ${key}`,
    "x-failoverlm-feature": feature,
    "x-request-id": requestId,
  });
  /** What the client saw, per request id: for the checks against Prometheus and the ledger. */
  const sent: { requestId: string; kind: "chat" | "prompt"; status: number }[] = [];

  // Prompt runs: every ticket through every model.
  interface Run {
    ticket: Ticket;
    status: number;
    ms: number;
    right: boolean;
    repaired: boolean;
    requestId: string;
  }
  const runs = new Map<string, Run[]>();
  for (const { model, route } of models) {
    const list: Run[] = [];
    for (const ticket of tickets) {
      const requestId = `${run}-${route}-${ticket.id}`;
      const started = performance.now();
      const res = await fetch(`${gatewayUrl}/v1/prompts/run`, {
        method: "POST",
        headers: headers("triage", requestId),
        body: JSON.stringify({ prompt: PROMPT, route, variables: { ticket_text: ticket.text } }),
      });
      const body = (await res.json()) as { output?: Record<string, unknown>; checks?: { repaired: boolean } };
      const ms = Math.round(performance.now() - started);
      const output = body.output ?? {};
      const right = res.status === 200 && output.category === ticket.category && output.priority === ticket.priority && output.wants_refund === ticket.wants_refund;
      list.push({ ticket, status: res.status, ms, right, repaired: body.checks?.repaired === true, requestId });
      sent.push({ requestId, kind: "prompt", status: res.status });
      process.stderr.write(res.status === 200 ? "." : "x");
    }
    process.stderr.write(` ${model}\n`);
    runs.set(model, list);
  }

  // Streamed chats on the flaky route: the primary breaks after 4 tokens every time.
  const chats = Number(values.chats);
  fake.script("primary", ...Array.from({ length: chats }, () => ({ failAfterTokens: 4, failMode: "error-event" as const, tokenDelayMs: 5 })));
  for (let i = 0; i < chats; i++) {
    const requestId = `${run}-flaky-${i}`;
    const res = await fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: headers("chat", requestId),
      body: JSON.stringify({ model: "flaky", stream: true, messages: [{ role: "user", content: "Say the pangram." }] }),
    });
    await res.text();
    sent.push({ requestId, kind: "chat", status: res.status });
  }
  process.stderr.write(`${chats} flaky chats\n`);

  // Two the gateway refuses: no key (401), and a body that isn't JSON (400).
  for (const [requestId, init] of [
    [`${run}-nokey`, { method: "POST", headers: { "content-type": "application/json", "x-request-id": `${run}-nokey` }, body: "{}" }],
    [`${run}-badbody`, { method: "POST", headers: headers("chat", `${run}-badbody`), body: "{not json" }],
  ] as const) {
    const res = await fetch(`${gatewayUrl}/v1/chat/completions`, init);
    await res.text();
    sent.push({ requestId, kind: "chat", status: res.status });
  }

  // Stopping the gateway flushes its last spans and metrics.
  child.kill("SIGTERM");
  await once(child, "exit");
  await new Promise((resolve) => setTimeout(resolve, 5_000)); // the collector's own batching

  // ---- Check 1: the ledger ----

  const { rows } = await db.query<{
    request_id: string;
    attempt_no: number;
    tenant_id: string;
    feature: string;
    route: string;
    provider: string;
    model: string;
    prompt_id: string | null;
    prompt_version: number | null;
    input_tokens: number;
    output_tokens: number;
    usage_source: string;
    shadow_micros: string;
    trace_id: string | null;
    key_id: string | null;
    outcome: string;
  }>(
    `select request_id, attempt_no, tenant_id, feature, route, provider, model, prompt_id, prompt_version, input_tokens, output_tokens,
            usage_source, shadow_micros, trace_id, key_id, outcome
       from attempts where request_id like $1 order by request_id, attempt_no`,
    [`${run}-%`],
  );
  const requestOf = (requestId: string) => requestId.replace(/\.repair$/, "");
  const full = rows.filter(
    (row) =>
      row.tenant_id === TENANT &&
      row.key_id === record.id &&
      row.trace_id !== null &&
      row.usage_source !== "" &&
      (row.feature === "chat" || (row.prompt_id === "ticket-triage" && row.prompt_version === 3)),
  );
  const tracesByRequest = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = tracesByRequest.get(requestOf(row.request_id)) ?? new Set<string>();
    if (row.trace_id !== null) set.add(row.trace_id);
    tracesByRequest.set(requestOf(row.request_id), set);
  }
  const oneTracePerRequest = [...tracesByRequest.values()].filter((set) => set.size === 1).length;
  const traceIds = [...new Set(rows.flatMap((row) => (row.trace_id === null ? [] : [row.trace_id])))];

  // ---- Check 2: Tempo has each trace, with the spans expected ----

  // Tempo takes a few seconds to make a trace findable: the misses are asked again for up to 30 s.
  const traces = new Map<string, string[]>();
  for (let waited = 0; waited <= 30_000 && traces.size < traceIds.length; waited += 3_000) {
    if (waited > 0) await new Promise((resolve) => setTimeout(resolve, 3_000));
    for (const traceId of traceIds.filter((id) => !traces.has(id))) {
      const res = await fetch(`${values.tempo}/api/traces/${traceId}`, { headers: { accept: "application/json" } });
      if (res.status === 200) traces.set(traceId, spanNames(await res.json()));
      else await res.body?.cancel();
    }
  }
  const found = traces.size;
  const neverFound = rows.filter((row) => row.trace_id !== null && !traces.has(row.trace_id)).map((row) => requestOf(row.request_id).slice(run.length + 1));
  const missingSpans: string[] = [];
  const spanCounts: number[] = [];
  for (const [traceId, names] of traces) {
    spanCounts.push(names.length);
    const isPrompt = names.includes("POST /v1/prompts/run");
    const expected = isPrompt ? ["POST /v1/prompts/run", "failoverlm.prompt_run", "failoverlm.checks"] : ["POST /v1/chat/completions"];
    if (!names.some((name) => name.startsWith("chat "))) expected.push("chat <model>");
    for (const name of expected) if (!names.includes(name)) missingSpans.push(`${traceId.slice(0, 8)}: ${name}`);
  }

  // ---- Check 3: Prometheus counted what the client sent ----

  const promRows = await promQuery(`sum by (kind, sli, outcome) (failoverlm_requests_total{service_instance_id="${run}"})`);
  const promTotal = promRows.reduce((total, entry) => total + entry.value, 0);
  const promFailovers = (await promQuery(`sum(failoverlm_failovers_total{service_instance_id="${run}"})`))[0]?.value ?? 0;
  const promBreaker = await promQuery(`sum by (from, to) (failoverlm_breaker_transitions_total{service_instance_id="${run}"})`);
  const promFallbacks = (await promQuery(`sum(failoverlm_fallbacks_total{service_instance_id="${run}"})`))[0]?.value ?? 0;
  const promRepairs = (await promQuery(`sum(failoverlm_prompt_runs_total{service_instance_id="${run}", outcome="repaired"})`))[0]?.value ?? 0;

  // ---- Check 4: the logs ----

  const entries = logLines.flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  const requestLines = entries.filter((entry) => entry.event === "request" && typeof entry.requestId === "string" && entry.requestId.startsWith(run));
  const withTraceId = requestLines.filter((entry) => typeof entry.traceId === "string").length;
  const logFailovers = entries.filter((entry) => entry.event === "failover").length;
  const fragments = tickets.map((ticket) => ticket.text.slice(0, 24));
  const leaks = logLines.filter((line) => fragments.some((fragment) => line.includes(fragment))).length;

  // ---- Cost against quality ----

  const points: (ModelPoint & { tokensPerRun: number; p95Ms: number; ok: number; repaired: number; failed: number })[] = models.map(({ model, route }) => {
    const list = runs.get(model) ?? [];
    const right = list.filter((entry) => entry.right).length;
    const modelRows = rows.filter((row) => row.route === route);
    const shadowMicros = modelRows.reduce((total, row) => total + Number(row.shadow_micros), 0);
    const tokens = modelRows.reduce((total, row) => total + row.input_tokens + row.output_tokens, 0);
    const times = list.map((entry) => entry.ms).sort((a, b) => a - b);
    return {
      name: model,
      runs: list.length,
      right,
      interval: wilson(right, list.length),
      costPer1k: list.length === 0 ? 0 : (shadowMicros / list.length) * 1_000 / 1e6,
      tokensPerRun: list.length === 0 ? 0 : Math.round(tokens / list.length),
      p50Ms: quantile(times, 0.5),
      p95Ms: quantile(times, 0.95),
      ok: list.filter((entry) => entry.status === 200 && !entry.repaired).length,
      repaired: list.filter((entry) => entry.repaired).length,
      failed: list.filter((entry) => entry.status !== 200).length,
    };
  });

  // ---- The record ----

  const date = new Date().toISOString().slice(0, 10);
  const svgName = `${date}-cost-quality.svg`;
  const svg = costQualitySvg(points, {
    title: `${PROMPT} on three local models: right answers against cost`,
    subtitle: [
      `${tickets.length} labelled tickets per model; right = category, priority and refund all correct; bars are 95% intervals.`,
      `Cost: each model's measured tokens at one reference price ($0.15 in, $0.60 out per million), repairs included.`,
    ],
    xLabel: "Cost per 1,000 runs at the reference price (USD)",
    yLabel: "Runs with all three right",
  });
  await writeFile(`${root}docs/measurements/${svgName}`, svg);
  // The chart's numbers, so it can be drawn again without running the models again.
  await writeFile(`${root}docs/measurements/${date}-cost-quality.json`, `${JSON.stringify({ run, prompt: PROMPT, shadowPrice: SHADOW, points }, null, 2)}\n`);

  const promRequests = (kind: string) => promRows.filter((entry) => entry.labels.kind === kind).reduce((total, entry) => total + entry.value, 0);
  const lines = [
    `# Telemetry on real traffic, and cost against quality, ${date}`,
    "",
    `Run \`${run}\`: \`npm run measure:telemetry\`. The gateway as its own process (scripts/gateway.ts), with OpenTelemetry on`,
    "(OTLP/HTTP to the local `grafana/otel-lgtm` stack), budgets, the Postgres ledger and a tenant key made for the run and revoked after it.",
    `Local models through Ollama on this Mac; the fake provider for the route that breaks. Synthetic tickets only (evals/tickets.jsonl).`,
    "",
    "## Traffic",
    "",
    `| What | Requests |`,
    `|---|---:|`,
    ...models.map(({ model }) => `| ${PROMPT} on ${model} | ${runs.get(model)?.length ?? 0} |`),
    `| Streamed chats, first target breaks mid-stream | ${chats} |`,
    `| Refused by the gateway (no key; bad body) | 2 |`,
    `| **Total** | **${sent.length}** |`,
    "",
    "## Checked four ways",
    "",
    "| Check | Result |",
    "|---|---|",
    `| Ledger rows for the run | ${rows.length} (repair calls and failover continuations are rows of their own) |`,
    `| … with every field filled: tenant, key, feature, route, provider, model, tokens, shadow cost, trace id, and prompt id and version on prompt runs | ${full.length} of ${rows.length} |`,
    `| Requests whose rows all share one trace id | ${oneTracePerRequest} of ${tracesByRequest.size} |`,
    `| Traces found in Tempo by the ledger's trace id | ${found} of ${traceIds.length}${neverFound.length > 0 ? ` (not found: ${[...new Set(neverFound)].join(", ")})` : ""} |`,
    `| … with the spans expected (request, attempt; prompt run and checks for prompt runs) | ${found - new Set(missingSpans.map((entry) => entry.slice(0, 8))).size} of ${found}${missingSpans.length > 0 ? ` (missing: ${missingSpans.slice(0, 5).join("; ")})` : ""} |`,
    `| Spans per trace | median ${quantile([...spanCounts].sort((a, b) => a - b), 0.5)}, most ${Math.max(0, ...spanCounts)} |`,
    `| Requests counted by Prometheus (failoverlm_requests_total, this run) | ${promTotal} of ${sent.length} sent: ${promRequests("prompt")} prompt runs, ${promRequests("chat")} chats |`,
    `| Failovers: Prometheus / logs | ${promFailovers} / ${logFailovers} |`,
    `| Fallbacks (answered by the route's second target from the start) | ${promFallbacks} |`,
    `| Breaker changes | ${promBreaker.map((entry) => `${entry.labels.from} → ${entry.labels.to}: ${entry.value}`).join(", ") || "none"} |`,
    `| Prompt runs repaired (Prometheus) | ${promRepairs} |`,
    `| Request log lines with a trace id | ${withTraceId} of ${requestLines.length} |`,
    `| Log lines with ticket text in them | ${leaks} of ${logLines.length} |`,
    "",
    "Requests by outcome, as Prometheus counted them:",
    "",
    "| Kind | Outcome | SLI | Requests |",
    "|---|---|---|---:|",
    ...promRows
      .sort((a, b) => b.value - a.value)
      .map((entry) => `| ${entry.labels.kind} | ${entry.labels.outcome} | ${entry.labels.sli} | ${entry.value} |`),
    "",
    "## Cost against quality",
    "",
    `![${PROMPT}: right answers against cost on three local models](${svgName})`,
    "",
    "| Model | All three right | 95% interval | OK first time | Repaired | Failed | Tokens a run | Cost per 1,000 runs | Median | p95 |",
    "|---|---:|---|---:|---:|---:|---:|---:|---:|---:|",
    ...points.map(
      (point) =>
        `| ${point.name} | ${point.right}/${point.runs} | ${Math.round(point.interval[0] * 100)}–${Math.round(point.interval[1] * 100)}% | ${point.ok} | ${point.repaired} | ${point.failed} | ${point.tokensPerRun} | $${point.costPer1k.toFixed(4)} | ${(point.p50Ms / 1000).toFixed(1)} s | ${(point.p95Ms / 1000).toFixed(1)} s |`,
    ),
    "",
    `Cost is the shadow price (${SHADOW.id}) on each model's measured tokens: one price for all three, so the`,
    "differences are token differences (prompt length in each model's tokenizer, answer length, repairs), not price differences.",
    "Personal data in the tickets was redacted before the models saw it (the route default since S6).",
    "",
  ];
  await writeFile(`${root}docs/measurements/${date}-telemetry.md`, lines.join("\n"));
  console.log(lines.join("\n"));
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
}

// ---- Helpers ----

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function reachable(url: string, what: string, init: RequestInit = {}): Promise<Response> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(3_000) });
    if (res.status >= 500) fail(`${what} answered ${res.status}`);
    return res;
  } catch {
    return fail(`${what} isn't reachable`);
  }
}

async function promQuery(query: string): Promise<{ labels: Record<string, string>; value: number }[]> {
  const res = await fetch(`${values.prometheus}/api/v1/query?query=${encodeURIComponent(query)}`);
  const body = (await res.json()) as { data: { result: { metric: Record<string, string>; value: [number, string] }[] } };
  return body.data.result.map((entry) => ({ labels: entry.metric, value: Number(entry.value[1]) }));
}

/** Span names in Tempo's OTLP-JSON answer (batches or resourceSpans, by version). */
function spanNames(body: unknown): string[] {
  const top = body as { batches?: unknown[]; resourceSpans?: unknown[]; trace?: { resourceSpans?: unknown[] } };
  const resources = (top.batches ?? top.resourceSpans ?? top.trace?.resourceSpans ?? []) as { scopeSpans?: { spans?: { name: string }[] }[] }[];
  return resources.flatMap((resource) => (resource.scopeSpans ?? []).flatMap((scope) => (scope.spans ?? []).map((span) => span.name)));
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0;
}
