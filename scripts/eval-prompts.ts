/**
 * Runs prompt versions on the labelled test set through the real gateway
 * (POST /v1/prompts/run, with its output checks and one repair) against local
 * models in Ollama, and compares them.
 *
 *   npm run eval:prompts
 *   npm run eval:prompts -- --models mistral,llama3 --prompts ticket-triage@1,ticket-triage@2
 *   npm run eval:prompts -- --route default --config config/failoverlm.example.json
 *   npm run eval:prompts -- --limit 5           (a quick look)
 *
 * Before a pin moves (checkpoint 2), the version is evaluated on every model
 * the routes that serve it can reach: --route takes the models from a route's
 * chain, and lists the targets it can't run here (anything not in Ollama).
 *
 * For each version and model: what the checks did (ok first time, cheap fix,
 * repaired, failed), accuracy against the labels with a 95% Wilson interval,
 * apart for the tickets versions were written against (dev) and the held-out
 * ones, and outputs that reached the caller although they break the prompt's
 * schema or rules. That judge reads the schema and rules from the prompt file
 * (checkpoint 2), but counts words with its own code, not the checks'. Each
 * prompt's versions are compared in turn (v1 with v2, v2 with v3), case by
 * case: on how many tickets each was right where the other was wrong, with an
 * exact McNemar test.
 *
 * Writes docs/measurements/<date>-prompts-<model>.md, one per model.
 */
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { compileSchema } from "../src/checks/schema.ts";
import type { Scalar } from "../src/checks/types.ts";
import { isLocal, loadConfig, parseConfig, resolveRoute } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { loadPrompts, promptKey } from "../src/prompts/registry.ts";
import type { Prompt } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { mcnemar, wilson } from "./evals/stats.ts";
import { words } from "./evals/words.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    model: { type: "string" },
    models: { type: "string" },
    route: { type: "string" },
    config: { type: "string", default: `${root}config/failoverlm.example.json` },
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
  /** dev: prompt versions were written against it; held_out: none was. */
  split: "dev" | "held_out";
  /** Synthetic personal data in the text, by kind: the gateway redacts it before the model sees it. */
  personal_data?: string[];
}

/** Which Ollama models to run: --models, --model, or every Ollama target of --route. */
async function modelsToRun(): Promise<string[]> {
  if (values.route === undefined) return (values.models ?? values.model ?? "mistral").split(",").map((model) => model.trim()).filter(Boolean);
  const routed = await loadConfig(values.config, process.env);
  const route = resolveRoute(routed, values.route);
  if (route === undefined) throw new Error(`no route "${values.route}" in ${values.config}`);
  const models: string[] = [];
  // A tiered route's prompts can run on either tier, so both chains are evaluated.
  const targets = route.difficulty === undefined ? route.targets : [...route.difficulty.fast.targets, ...route.difficulty.strong.targets];
  for (const target of targets) {
    if (isLocal(target.provider) && new URL(target.provider.baseUrl).port === "11434") models.push(target.model);
    else console.error(`Not run here: ${target.providerName}/${target.model} isn't in Ollama. Evaluate it where it runs before a pin on this route moves.`);
  }
  return models;
}
const models = await modelsToRun();
if (models.length === 0) throw new Error("no Ollama model to run");
if (values.out !== undefined && models.length > 1) throw new Error("--out names one file: use it with one model");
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
    // One route per model: each is a chain of one, so every answer is that model's own.
    routes: Object.fromEntries(models.map((model) => [model, { maxOutputTokens: 512, deadlineMs: 300_000, localOnly: true, targets: [{ provider: "ollama", model }] }])),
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


/** An independent judge: the prompt's schema and the rules in its file, applied by this script's own code. */
function judge(prompt: Prompt, output: unknown): string[] {
  if (prompt.format === "text") {
    const text = typeof output === "string" ? output.trim() : "";
    if (text === "") return ["empty"];
    return prompt.rules.flatMap((rule) => (rule.kind === "maxWords" && rule.field === undefined && words(text) > rule.max ? [`${words(text)} words, max ${rule.max}`] : []));
  }
  const problems = compileSchema(prompt.schema ?? {})(output);
  if (problems.length > 0) return problems;
  const value = output as Record<string, unknown>;
  for (const rule of prompt.rules) {
    if (rule.kind === "requires") {
      if (value[rule.when.field] === rule.when.equals && !rule.then.oneOf.includes(value[rule.then.field] as Scalar)) {
        problems.push(`${rule.when.field} ${String(rule.when.equals)} without ${rule.then.field} ${rule.then.oneOf.join("/")}`);
      }
    } else if (rule.field !== undefined && typeof value[rule.field] === "string" && words(value[rule.field] as string) > rule.max) {
      problems.push(`${rule.field} ${words(value[rule.field] as string)} words, max ${rule.max}`);
    }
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

async function runOne(model: string, prompt: Prompt, ticket: Ticket): Promise<Result> {
  const started = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": `eval-${prompt.id}-${prompt.version}-${ticket.id}` },
    body: JSON.stringify({ prompt: promptKey(prompt), route: model, variables: { ticket_text: ticket.text } }),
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

const pct = (k: number, n: number) => (n === 0 ? "—" : `${k}/${n} (${Math.round((100 * k) / n)}%)`);
const interval = (k: number, n: number) => {
  const [low, high] = wilson(k, n);
  return `${Math.round(100 * low)}–${Math.round(100 * high)}%`;
};

const machine = cpus()[0]?.model.trim() ?? "unknown CPU";
const date = new Date().toISOString().slice(0, 10);
const heldOut = tickets.filter((ticket) => ticket.split === "held_out").length;
const withPersonalData = tickets.filter((ticket) => (ticket.personal_data?.length ?? 0) > 0).length;

for (const model of models) {
  const results = new Map<string, Result[]>();
  for (const prompt of versions) {
    const list: Result[] = [];
    for (const ticket of tickets) {
      list.push(await runOne(model, prompt, ticket));
      process.stderr.write(".");
    }
    process.stderr.write(` ${promptKey(prompt)} on ${model}\n`);
    results.set(promptKey(prompt), list);
  }

  // ---- Report ----

  const lines: string[] = [];
  lines.push(`# Prompt versions on ${model}, ${date}`, "");
  lines.push(
    `Generated by \`npm run eval:prompts -- --models ${model}\`: ${tickets.length} labelled tickets ([\`evals/tickets.jsonl\`](../../evals/tickets.jsonl)), ${tickets.length - heldOut} that prompt versions were written against (dev) and ${heldOut} held out, ${withPersonalData} with synthetic personal data, through the gateway's \`/v1/prompts/run\` (output checks and one repair; personal data redacted before the model sees it), Ollama on this machine (${machine}), temperature 0.`,
    "",
  );
  lines.push("| Prompt | Task | First time | Cheap fix | Repaired | Failed checks | Upstream error | Right (all labelled fields) | 95% interval | Right, dev | Right, held out | Invalid output returned | Avg time | Avg tokens |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const prompt of versions) {
    const list = results.get(promptKey(prompt)) ?? [];
    const n = list.length;
    const count = (outcome: Outcome) => list.filter((result) => result.outcome === outcome).length;
    const scored = prompt.id !== "ticket-summary";
    const right = list.filter((result) => result.right.all === true).length;
    const invalid = list.filter((result) => result.invalidReturned.length > 0).length;
    const inSplit = (split: Ticket["split"]) => {
      const part = list.filter((result) => result.ticket.split === split);
      return scored ? pct(part.filter((result) => result.right.all === true).length, part.length) : "—";
    };
    lines.push(
      `| ${promptKey(prompt)} | ${prompt.task} | ${count("ok")} | ${count("cheap fix")} | ${count("repaired")} | ${count("failed checks")} | ${count("upstream error")} | ${scored ? pct(right, n) : "no labels"} | ${scored ? interval(right, n) : "—"} | ${inSplit("dev")} | ${inSplit("held_out")} | ${invalid} | ${(list.reduce((sum, result) => sum + result.ms, 0) / Math.max(1, n) / 1000).toFixed(1)} s | ${Math.round(list.reduce((sum, result) => sum + result.tokens, 0) / Math.max(1, n))} |`,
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

  if (withPersonalData > 0) {
    lines.push("", "## Tickets with personal data", "", `The ${withPersonalData} tickets with synthetic personal data, which the model saw as placeholders (<EMAIL_1> and so on).`, "");
    lines.push("| Prompt | Right on these | Right on the rest | Invalid output returned on these |", "|---|---|---|---|");
    for (const prompt of versions.filter((candidate) => candidate.id !== "ticket-summary")) {
      const list = results.get(promptKey(prompt)) ?? [];
      const these = list.filter((result) => (result.ticket.personal_data?.length ?? 0) > 0);
      const rest = list.filter((result) => (result.ticket.personal_data?.length ?? 0) === 0);
      const right = (part: Result[]) => pct(part.filter((result) => result.right.all === true).length, part.length);
      lines.push(`| ${promptKey(prompt)} | ${right(these)} | ${right(rest)} | ${these.filter((result) => result.invalidReturned.length > 0).length} |`);
    }
  }

  lines.push("", "## Every case", "");
  for (const prompt of versions) {
    const list = results.get(promptKey(prompt)) ?? [];
    const show = (result: Result) => {
      if (result.status !== 200) return `HTTP ${result.status} ${String(result.output)}`;
      const isObject = typeof result.output === "object" && result.output !== null && !Array.isArray(result.output);
      if (prompt.id !== "ticket-summary" && !isObject) return `${JSON.stringify(result.output)} (not an object)`;
      if (prompt.id === "ticket-triage") {
        const value = result.output as Record<string, unknown>;
        return `${String(value.category)} / ${String(value.priority)} / ${String(value.wants_refund)}`;
      }
      if (prompt.id === "ticket-sentiment") return String((result.output as Record<string, unknown>).sentiment);
      return `${words(String(result.output))} words`;
    };
    const truth = (ticket: Ticket) =>
      prompt.id === "ticket-triage" ? `${ticket.category} / ${ticket.priority} / ${ticket.wants_refund}` : prompt.id === "ticket-sentiment" ? ticket.sentiment : "—";
    lines.push(`### ${promptKey(prompt)}`, "", "| Ticket | Set | Label | Output | Checks | Right | Invalid returned |", "|---|---|---|---|---|---|---|");
    for (const result of list) {
      const right = result.right.all === undefined ? "—" : result.right.all ? "yes" : "**no**";
      const set = result.ticket.split === "held_out" ? `held out${(result.ticket.personal_data?.length ?? 0) > 0 ? ", personal data" : ""}` : "dev";
      lines.push(`| ${result.ticket.id} | ${set} | ${truth(result.ticket)} | ${show(result)} | ${result.outcome} | ${right} | ${result.invalidReturned.join("; ") || "—"} |`);
    }
    lines.push("");
  }

  const out = values.out ?? `${root}docs/measurements/${date}-prompts-${model.replace(/[^a-z0-9.-]/gi, "-")}.md`;
  await writeFile(out, `${lines.join("\n").trimEnd()}\n`);
  console.log(lines.slice(0, lines.indexOf("## Every case")).join("\n").trimEnd());
  console.log(`\nWritten: ${out}`);
}
gateway.closeAllConnections();
gateway.close();
