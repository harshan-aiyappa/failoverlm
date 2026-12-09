/**
 * Runs prompt versions on the labelled test set through the real gateway
 * (POST /v1/prompts/run, with its output checks and one repair) against a
 * local model in Ollama, and compares them.
 *
 *   npm run eval:prompts
 *   npm run eval:prompts -- --model llama3 --prompts ticket-triage@1,ticket-triage@2
 *   npm run eval:prompts -- --limit 5           (a quick look)
 *
 * For each version: what the checks did (ok first time, cheap fix, repaired,
 * failed), accuracy against the labels with a 95% Wilson interval, and
 * outputs that reached the caller although they break the prompt's schema or
 * rules (judged here independently of the checks). Each prompt's versions
 * are compared in turn (v1 with v2, v2 with v3), case by case: on how many
 * tickets each was right where the other was wrong, with an exact McNemar test.
 *
 * Writes docs/measurements/<date>-prompts-<model>.md.
 */
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { compileSchema } from "../src/checks/schema.ts";
import { parseConfig } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { loadPrompts, promptKey } from "../src/prompts/registry.ts";
import type { Prompt } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    model: { type: "string", default: "mistral" },
    prompts: { type: "string", default: "ticket-triage@1,ticket-triage@2,ticket-triage@3,ticket-sentiment@1,ticket-sentiment@2,ticket-summary@1" },
    set: { type: "string", default: `${root}evals/tickets.jsonl` },
    limit: { type: "string" },
    out: { type: "string" },
  },
});

interface Ticket {
  id: string;
  text: string;
  category: string;
  priority: string;
  wants_refund: boolean;
  sentiment: string;
  source: string;
}
const tickets = (await readFile(values.set, "utf8"))
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Ticket)
  .slice(0, values.limit === undefined ? undefined : Number(values.limit));

const registry = await loadPrompts(`${root}prompts/`);
const versions = values.prompts.split(",").map((ref) => {
  const [id = "", version = ""] = ref.trim().split("@");
  const prompt = registry.get(id, Number(version));
  if (prompt === undefined) throw new Error(`no prompt ${ref}`);
  return prompt;
});

const config = parseConfig(
  {
    providers: { ollama: { baseUrl: "http://localhost:11434/v1", firstTokenTimeoutMs: 120_000, tokenGapTimeoutMs: 30_000 } },
    routes: { eval: { maxOutputTokens: 512, deadlineMs: 300_000, localOnly: true, targets: [{ provider: "ollama", model: values.model }] } },
  },
  {},
);
const logs: { event: string; fields: LogFields }[] = [];
const log = (event: string, fields: LogFields = {}) => void logs.push({ event, fields });
const chat = createChatHandler({ env: {}, health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }) });
const gateway = createGatewayServer({ config, log, chat, prompts: { registry, run: createPromptRunner({ chat }), drafts: true } });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/prompts/run`;

type Outcome = "ok" | "cheap fix" | "repaired" | "failed checks" | "upstream error";
interface Result {
  ticket: Ticket;
  outcome: Outcome;
  status: number;
  output: unknown;
  /** The labelled fields this task is scored on: which were right. Empty for summaries (no labels). */
  right: Record<string, boolean>;
  /** Returned to the caller although it breaks the schema or a rule. */
  invalidReturned: string[];
  ms: number;
  tokens: number;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** An independent judge: the prompt's schema, plus its rules written out by hand for these prompts. */
function judge(prompt: Prompt, output: unknown): string[] {
  if (prompt.format === "text") {
    const text = typeof output === "string" ? output.trim() : "";
    if (text === "") return ["empty"];
    return words(text) > 40 ? [`${words(text)} words`] : [];
  }
  const problems = compileSchema(prompt.schema ?? {})(output);
  if (problems.length > 0) return problems;
  const value = output as Record<string, unknown>;
  if (prompt.id === "ticket-triage") {
    if (value.wants_refund === true && value.category !== "billing") problems.push("refund without billing");
    if (typeof value.summary === "string" && words(value.summary) > 12) problems.push(`summary ${words(value.summary)} words`);
  }
  return problems;
}

function score(prompt: Prompt, ticket: Ticket, output: unknown): Record<string, boolean> {
  const value = (typeof output === "object" && output !== null ? output : {}) as Record<string, unknown>;
  if (prompt.id === "ticket-triage") {
    const right = { category: value.category === ticket.category, priority: value.priority === ticket.priority, wants_refund: value.wants_refund === ticket.wants_refund };
    return { ...right, all: right.category && right.priority && right.wants_refund };
  }
  if (prompt.id === "ticket-sentiment") return { all: value.sentiment === ticket.sentiment };
  return {};
}

async function runOne(prompt: Prompt, ticket: Ticket): Promise<Result> {
  const started = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": `eval-${prompt.id}-${prompt.version}-${ticket.id}` },
    body: JSON.stringify({ prompt: promptKey(prompt), route: "eval", variables: { ticket_text: ticket.text } }),
  });
  const body = (await res.json()) as { output?: unknown; checks?: { cheap_fix: boolean; repaired: boolean }; usage?: { total_tokens: number }; error?: { code: string } };
  const ms = Math.round(performance.now() - started);
  if (res.status !== 200) {
    const outcome: Outcome = body.error?.code?.startsWith("output_") === true ? "failed checks" : "upstream error";
    return { ticket, outcome, status: res.status, output: body.error?.code, right: {}, invalidReturned: [], ms, tokens: 0 };
  }
  const outcome: Outcome = body.checks?.repaired === true ? "repaired" : body.checks?.cheap_fix === true ? "cheap fix" : "ok";
  return {
    ticket,
    outcome,
    status: 200,
    output: body.output,
    right: score(prompt, ticket, body.output),
    invalidReturned: judge(prompt, body.output),
    ms,
    tokens: body.usage?.total_tokens ?? 0,
  };
}

/** 95% Wilson interval for k of n. */
function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = k / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  return [(centre - spread) / scale, (centre + spread) / scale];
}

/** Exact two-sided McNemar p-value from the discordant pairs. */
function mcnemar(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  let tail = 0;
  for (let i = 0; i <= Math.min(onlyA, onlyB); i++) tail += choose(n, i) / 2 ** n;
  return Math.min(1, 2 * tail);
}
function choose(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

const pct = (k: number, n: number) => `${k}/${n} (${n === 0 ? 0 : Math.round((100 * k) / n)}%)`;
const interval = (k: number, n: number) => {
  const [low, high] = wilson(k, n);
  return `${Math.round(100 * low)}–${Math.round(100 * high)}%`;
};

const results = new Map<string, Result[]>();
for (const prompt of versions) {
  const list: Result[] = [];
  for (const ticket of tickets) {
    list.push(await runOne(prompt, ticket));
    process.stderr.write(".");
  }
  process.stderr.write(` ${promptKey(prompt)}\n`);
  results.set(promptKey(prompt), list);
}
gateway.closeAllConnections();
gateway.close();

// ---- Report ----

const lines: string[] = [];
const date = new Date().toISOString().slice(0, 10);
lines.push(`# Prompt versions on ${values.model}, ${date}`, "");
lines.push(
  `Generated by \`npm run eval:prompts -- --model ${values.model}\`: ${tickets.length} labelled tickets ([\`evals/tickets.jsonl\`](../../evals/tickets.jsonl)) through the gateway's \`/v1/prompts/run\` (output checks and one repair), Ollama on this machine (Apple M4), temperature 0.`,
  "",
);
lines.push("| Prompt | Task | First time | Cheap fix | Repaired | Failed checks | Upstream error | Right (all labelled fields) | 95% interval | Invalid output returned | Avg time | Avg tokens |");
lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const prompt of versions) {
  const list = results.get(promptKey(prompt)) ?? [];
  const n = list.length;
  const count = (outcome: Outcome) => list.filter((result) => result.outcome === outcome).length;
  const scored = prompt.id !== "ticket-summary";
  const right = list.filter((result) => result.right.all === true).length;
  const invalid = list.filter((result) => result.invalidReturned.length > 0).length;
  lines.push(
    `| ${promptKey(prompt)} | ${prompt.task} | ${count("ok")} | ${count("cheap fix")} | ${count("repaired")} | ${count("failed checks")} | ${count("upstream error")} | ${scored ? pct(right, n) : "no labels"} | ${scored ? interval(right, n) : "—"} | ${invalid} | ${(list.reduce((sum, result) => sum + result.ms, 0) / Math.max(1, n) / 1000).toFixed(1)} s | ${Math.round(list.reduce((sum, result) => sum + result.tokens, 0) / Math.max(1, n))} |`,
  );
}

const triage = versions.filter((prompt) => prompt.id === "ticket-triage");
if (triage.length > 0) {
  lines.push("", "## ticket-triage, field by field", "", "| Version | category | priority | wants_refund | all three |", "|---|---|---|---|---|");
  for (const prompt of triage) {
    const list = results.get(promptKey(prompt)) ?? [];
    const field = (name: string) => pct(list.filter((result) => result.right[name] === true).length, list.length);
    lines.push(`| ${promptKey(prompt)} | ${field("category")} | ${field("priority")} | ${field("wants_refund")} | ${field("all")} |`);
  }
}
// Each labelled prompt's versions, one after the other (v1 against v2, v2 against v3).
const pairs: [Prompt, Prompt][] = [];
for (const id of new Set(versions.filter((prompt) => prompt.id !== "ticket-summary").map((prompt) => prompt.id))) {
  const same = versions.filter((prompt) => prompt.id === id);
  for (let i = 1; i < same.length; i++) pairs.push([same[i - 1] as Prompt, same[i] as Prompt]);
}
if (pairs.length > 0) lines.push("", "## Versions against each other, ticket by ticket");
for (const [a, b] of pairs) {
  const ra = results.get(promptKey(a)) ?? [];
  const rb = results.get(promptKey(b)) ?? [];
  const onlyA = ra.filter((result, i) => result.right.all === true && rb[i]?.right.all !== true);
  const onlyB = rb.filter((result, i) => result.right.all === true && ra[i]?.right.all !== true);
  const p = mcnemar(onlyA.length, onlyB.length);
  lines.push("", `**${promptKey(a)} against ${promptKey(b)}.**`);
  lines.push(
    `Right only with ${promptKey(a)}: ${onlyA.length} (${onlyA.map((result) => result.ticket.id).join(", ") || "none"}). Right only with ${promptKey(b)}: ${onlyB.length} (${onlyB.map((result) => result.ticket.id).join(", ") || "none"}). Exact McNemar test on those: p = ${p.toFixed(3)}${p >= 0.05 ? " (no evidence either version is better on this set)" : ""}.`,
  );
}

lines.push("", "## Every case", "");
for (const prompt of versions) {
  const list = results.get(promptKey(prompt)) ?? [];
  const show = (result: Result) => {
    if (result.status !== 200) return `HTTP ${result.status} ${String(result.output)}`;
    if (prompt.id === "ticket-triage") {
      const value = result.output as Record<string, unknown>;
      return `${String(value.category)} / ${String(value.priority)} / ${String(value.wants_refund)}`;
    }
    if (prompt.id === "ticket-sentiment") return String((result.output as Record<string, unknown>).sentiment);
    return `${words(String(result.output))} words`;
  };
  const truth = (ticket: Ticket) =>
    prompt.id === "ticket-triage" ? `${ticket.category} / ${ticket.priority} / ${ticket.wants_refund}` : prompt.id === "ticket-sentiment" ? ticket.sentiment : "—";
  lines.push(`### ${promptKey(prompt)}`, "", "| Ticket | Label | Output | Checks | Right | Invalid returned |", "|---|---|---|---|---|---|");
  for (const result of list) {
    const right = result.right.all === undefined ? "—" : result.right.all ? "yes" : "**no**";
    lines.push(`| ${result.ticket.id} | ${truth(result.ticket)} | ${show(result)} | ${result.outcome} | ${right} | ${result.invalidReturned.join("; ") || "—"} |`);
  }
  lines.push("");
}

const out = values.out ?? `${root}docs/measurements/${date}-prompts-${values.model.replace(/[^a-z0-9.-]/gi, "-")}.md`;
await writeFile(out, `${lines.join("\n").trimEnd()}\n`);
console.log(lines.slice(0, lines.indexOf("## Every case")).join("\n").trimEnd());
console.log(`\nWritten: ${out}`);
