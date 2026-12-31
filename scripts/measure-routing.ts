/**
 * The per-tier table for routing by task difficulty (v1.1, slice D0; design note 10):
 * every item of evals/difficulty.jsonl answered once by the fast tier and once
 * by the strong tier, through the real gateway, scored exactly (no judge).
 *
 *   node scripts/measure-routing.ts                      (mistral against qwen3:8b)
 *   node scripts/measure-routing.ts --fast mistral --strong qwen3:8b --limit 10
 *   node scripts/measure-routing.ts --resume             (carry on after a stop)
 *   node scripts/measure-routing.ts --only t01,g0001 --out /some/dir/pilot   (a few items)
 *   node scripts/measure-routing.ts --strong-reasoning none --strong-max 150 --only <ticket ids> --out <file>
 *                                                        (the strong tier with thinking off, inside a prompt's cap)
 *
 * Any scorer can later be judged on this table offline, without calling a
 * model again (the RouterBench idea): it says, item by item, whether each tier
 * was right, and what it cost in tokens and time.
 *
 * - Tickets are answered with the pinned ticket-triage prompt (v1), rendered
 *   into chat messages, and right when category, priority and wants_refund all
 *   match. Maths and helpdesk tasks get one instruction to end with
 *   "Answer: <number>" (scripts/evals/answers.ts).
 * - Each tier gets the output room it needs. The fast tier keeps the prompt's
 *   own 150 tokens for tickets and has 512 for maths. The strong tier is a
 *   thinking model: Ollama counts its thinking inside max_tokens, and v1 has no
 *   way to turn thinking down per target (D1 adds one, ADR 0010 decision 10),
 *   so it gets 3,584 tokens and a 5-minute first-token limit. 3,584 because
 *   Ollama runs it with a 4,096-token context by default, and the prompt has to
 *   fit beside the answer.
 * - The fast tier runs first on every item, then the strong tier, so Ollama
 *   doesn't swap models between requests. Each result is appended as it lands,
 *   and --resume skips what is already there.
 *
 * Writes docs/measurements/<date>-routing-tiers.jsonl (one line per item and
 * tier) and docs/measurements/<date>-routing-tiers.md (the summary).
 */
import { once } from "node:events";
import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { cpus, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { LogFields } from "../src/log.ts";
import { loadPrompts, renderPrompt } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { ANSWER_INSTRUCTION, readAnswer, sameNumber } from "./evals/answers.ts";
import { loadDifficultySet } from "./evals/difficulty-items.ts";
import type { DifficultyItem } from "./evals/difficulty-items.ts";
import { mcnemar, wilson } from "./evals/stats.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const date = new Date().toISOString().slice(0, 10);
const { values } = parseArgs({
  options: {
    fast: { type: "string", default: "mistral" },
    strong: { type: "string", default: "qwen3:8b" },
    "fast-max": { type: "string", default: "512" },
    "strong-max": { type: "string", default: "3584" },
    /** The strong target's `reasoning` setting (ADR 0010, decision 10), sent as reasoning_effort. Default: none sent, so it thinks. */
    "strong-reasoning": { type: "string" },
    set: { type: "string", default: `${root}evals/difficulty.jsonl` },
    limit: { type: "string" },
    only: { type: "string" },
    out: { type: "string", default: `${root}docs/measurements/${date}-routing-tiers` },
    resume: { type: "boolean", default: false },
  },
});

type Tier = "fast" | "strong";
const TIERS: readonly Tier[] = ["fast", "strong"];
const model: Record<Tier, string> = { fast: values.fast, strong: values.strong };
const maxTokens: Record<Tier, number> = { fast: Number(values["fast-max"]), strong: Number(values["strong-max"]) };
const strongReasoning = values["strong-reasoning"];
if (strongReasoning !== undefined && !["none", "low", "medium", "high"].includes(strongReasoning)) throw new Error("--strong-reasoning: none, low, medium or high");
const TRIAGE_FAST_MAX = 150; // ticket-triage v1's own max_tokens
// The flat shadow price the example configs budget on (money.shadowPrice): the same for every model.
const SHADOW = { inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };
/** The six tickets in Hindi or Kannada (evals/README.md). */
const NON_ENGLISH = new Set(["t31", "t32", "t33", "t51", "t52", "t53"]);

interface Ticket {
  id: string;
  text: string;
  category: string;
  priority: string;
  wants_refund: boolean;
}
interface TierResult {
  id: string;
  tier: Tier;
  model: string;
  kind: DifficultyItem["kind"];
  split: DifficultyItem["split"];
  source: string;
  topic?: string;
  level?: string;
  status: number;
  right: boolean;
  /** Maths: whether the answer came from an "Answer:" line. Tickets: whether the reply parsed as JSON. */
  followedFormat: boolean;
  got: string;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  error?: string;
}

const only = values.only === undefined ? undefined : new Set(values.only.split(",").map((id) => id.trim()));
const items = (await loadDifficultySet(values.set))
  .filter((item) => only === undefined || only.has(item.id))
  .slice(0, values.limit === undefined ? undefined : Number(values.limit));
const tickets = new Map(
  (await readFile(`${root}evals/tickets.jsonl`, "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Ticket)
    .map((ticket) => [ticket.id, ticket]),
);
const registry = await loadPrompts(`${root}prompts/`);
const triage = registry.get("ticket-triage", 1);
if (triage === undefined) throw new Error("ticket-triage@1 is missing");

const config = parseConfig(
  {
    providers: { ollama: { baseUrl: "http://localhost:11434/v1", firstTokenTimeoutMs: 300_000, tokenGapTimeoutMs: 60_000 } },
    routes: Object.fromEntries(
      TIERS.map((tier) => {
        const reasoning = tier === "strong" && strongReasoning !== undefined ? { reasoning: strongReasoning } : {};
        return [tier, { maxOutputTokens: maxTokens[tier], deadlineMs: 600_000, localOnly: true, targets: [{ provider: "ollama", model: model[tier], ...reasoning }] }];
      }),
    ),
  },
  {},
);
const logs: { event: string; fields: LogFields }[] = [];
const log = (event: string, fields: LogFields = {}) => void logs.push({ event, fields });
const chat = createChatHandler({ env: {}, health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }) });
const gateway = createGatewayServer({ config, log, chat, prompts: { registry, run: createPromptRunner({ chat }) } });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

/** The first JSON object in a reply (models sometimes wrap it in prose or a code fence). */
function firstObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function answer(item: DifficultyItem, tier: Tier): Promise<TierResult> {
  const base = { id: item.id, tier, model: model[tier], kind: item.kind, split: item.split } as const;
  const extra = item.kind === "maths" ? { source: item.source, ...(item.topic !== undefined ? { topic: item.topic } : {}), ...(item.level !== undefined ? { level: item.level } : {}) } : { source: "tickets.jsonl" };
  let messages;
  let max = maxTokens[tier];
  const ticket = item.kind === "ticket" ? tickets.get(item.id) : undefined;
  if (item.kind === "ticket") {
    if (ticket === undefined) throw new Error(`no ticket ${item.id}`);
    const rendered = renderPrompt(triage as NonNullable<typeof triage>, { ticket_text: ticket.text });
    if (!rendered.ok) throw new Error(rendered.message);
    messages = rendered.messages;
    if (tier === "fast") max = TRIAGE_FAST_MAX;
  } else {
    messages = [{ role: "user", content: `${item.text}\n\n${ANSWER_INSTRUCTION}` }];
  }
  const started = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": `tiers-${tier}-${item.id}` },
    body: JSON.stringify({ model: tier, messages, max_tokens: max, temperature: 0, stream: false }),
  });
  const ms = Math.round(performance.now() - started);
  const body = (await res.json()) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { code?: string; message?: string };
  };
  const text = body.choices?.[0]?.message?.content ?? "";
  const common = {
    ...base,
    ...extra,
    status: res.status,
    finishReason: body.choices?.[0]?.finish_reason ?? "",
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
    ms,
  };
  if (res.status !== 200) return { ...common, right: false, followedFormat: false, got: "", error: body.error?.code ?? `HTTP ${res.status}` };
  if (ticket !== undefined) {
    const value = firstObject(text);
    const right = value !== undefined && value.category === ticket.category && value.priority === ticket.priority && value.wants_refund === ticket.wants_refund;
    return { ...common, right, followedFormat: value !== undefined, got: value === undefined ? text.slice(0, 60) : `${String(value.category)} / ${String(value.priority)} / ${String(value.wants_refund)}` };
  }
  const read = readAnswer(text);
  return { ...common, right: item.kind === "maths" && sameNumber(read.value, item.answer), followedFormat: read.followedFormat, got: read.value === undefined ? "" : String(read.value) };
}

// ---- Run, appending as we go ----

const jsonl = `${values.out}.jsonl`;
const done = new Map<string, TierResult>();
if (values.resume && existsSync(jsonl)) {
  for (const line of (await readFile(jsonl, "utf8")).split("\n").filter((row) => row.trim() !== "")) {
    const result = JSON.parse(line) as TierResult;
    done.set(`${result.tier}:${result.id}`, result);
  }
} else {
  await writeFile(jsonl, "");
}
for (const tier of TIERS) {
  let n = 0;
  for (const item of items) {
    n++;
    if (done.has(`${tier}:${item.id}`)) continue;
    const result = await answer(item, tier);
    done.set(`${tier}:${item.id}`, result);
    await appendFile(jsonl, `${JSON.stringify(result)}\n`);
    process.stderr.write(`${tier} ${n}/${items.length} ${item.id} ${result.right ? "right" : "wrong"} ${(result.ms / 1000).toFixed(1)} s ${result.outputTokens} tok${result.error !== undefined ? ` ${result.error}` : ""}\n`);
  }
}
gateway.closeAllConnections();
gateway.close();

// ---- Report ----

const rows = (tier: Tier, pick: (item: DifficultyItem) => boolean = () => true) =>
  items.filter(pick).map((item) => done.get(`${tier}:${item.id}`)).filter((result): result is TierResult => result !== undefined);
const pct = (list: TierResult[]) => {
  const k = list.filter((result) => result.right).length;
  if (list.length === 0) return "—";
  const [low, high] = wilson(k, list.length);
  return `${k}/${list.length} (${Math.round((100 * k) / list.length)}%, ${Math.round(100 * low)}–${Math.round(100 * high)}%)`;
};
const quantile = (list: number[], q: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0);
};
const shadow = (list: TierResult[]) =>
  list.reduce((sum, result) => sum + (result.inputTokens * SHADOW.inputMicrosPerMTok + result.outputTokens * SHADOW.outputMicrosPerMTok) / 1_000_000, 0);

const groups: [string, (item: DifficultyItem) => boolean][] = [
  ["All items", () => true],
  ["Dev", (item) => item.split === "dev"],
  ["Held out", (item) => item.split === "held_out"],
  ["Tickets (triage, all three fields)", (item) => item.kind === "ticket"],
  ["Tickets in Hindi or Kannada", (item) => item.kind === "ticket" && NON_ENGLISH.has(item.id)],
  ["GSM8K", (item) => item.kind === "maths" && item.source.startsWith("gsm8k")],
  ["Helpdesk, easy", (item) => item.kind === "maths" && item.level === "easy"],
  ["Helpdesk, hard", (item) => item.kind === "maths" && item.level === "hard"],
];

const lines: string[] = [];
const machine = `${cpus()[0]?.model.trim() ?? "unknown CPU"}, ${Math.round(totalmem() / 2 ** 30)} GB`;
lines.push(`# Fast tier against strong tier, ${date}`, "");
lines.push(
  `Generated by \`node scripts/measure-routing.ts\`: ${items.length} items of [\`evals/difficulty.jsonl\`](../../evals/difficulty.jsonl), each answered once by each tier through the gateway (\`/v1/chat/completions\`, temperature 0), Ollama on this machine (${machine}), Node ${process.versions.node}.`,
  "",
  `- **Fast tier:** \`${model.fast}\`, ${maxTokens.fast} output tokens (tickets: the prompt's own ${TRIAGE_FAST_MAX}).`,
  strongReasoning === undefined
    ? `- **Strong tier:** \`${model.strong}\` with thinking on, ${maxTokens.strong} output tokens, thinking included (Ollama counts it inside max_tokens).`
    : `- **Strong tier:** \`${model.strong}\` with \`reasoning: "${strongReasoning}"\` (sent as reasoning_effort), ${maxTokens.strong} output tokens.`,
  "- **Scoring:** exact. Tickets: category, priority and wants_refund all right. Maths and helpdesk: the number on the last \"Answer:\" line, else the last number, to two decimal places.",
  `- **Shadow cost:** the example configs' flat shadow price (${SHADOW.inputMicrosPerMTok / 1_000_000} / ${SHADOW.outputMicrosPerMTok / 1_000_000} USD per million tokens in / out), the same for both models, so it only follows tokens. Both models are local and free.`,
  "",
);
lines.push("## Right answers, with 95% Wilson intervals", "", `| Items | Fast (\`${model.fast}\`) | Strong (\`${model.strong}\`) |`, "|---|---|---|");
for (const [name, pick] of groups) lines.push(`| ${name} | ${pct(rows("fast", pick))} | ${pct(rows("strong", pick))} |`);

lines.push("", "## Cost per item", "", "| | Fast | Strong |", "|---|---|---|");
const both = (fn: (list: TierResult[]) => string) => `${fn(rows("fast"))} | ${fn(rows("strong"))}`;
lines.push(`| Output tokens, mean | ${both((list) => String(Math.round(list.reduce((sum, result) => sum + result.outputTokens, 0) / Math.max(1, list.length))))} |`);
lines.push(`| Time, p50 | ${both((list) => `${(quantile(list.map((result) => result.ms), 0.5) / 1000).toFixed(1)} s`)} |`);
lines.push(`| Time, p95 | ${both((list) => `${(quantile(list.map((result) => result.ms), 0.95) / 1000).toFixed(1)} s`)} |`);
lines.push(`| Shadow cost, all items | ${both((list) => `${Math.round(shadow(list))} µUSD`)} |`);
lines.push(`| Ran out of tokens (finish \`length\`) | ${both((list) => String(list.filter((result) => result.finishReason === "length").length))} |`);
lines.push(`| Kept the answer format | ${both((list) => `${list.filter((result) => result.followedFormat).length}/${list.length}`)} |`);
lines.push(`| Gateway errors | ${both((list) => String(list.filter((result) => result.status !== 200).length))} |`);

const paired = items.filter((item) => done.has(`fast:${item.id}`) && done.has(`strong:${item.id}`));
const right = (tier: Tier, item: DifficultyItem) => done.get(`${tier}:${item.id}`)?.right === true;
const onlyFast = paired.filter((item) => right("fast", item) && !right("strong", item));
const onlyStrong = paired.filter((item) => !right("fast", item) && right("strong", item));
const fastRight = paired.filter((item) => right("fast", item)).length;
const strongRight = paired.filter((item) => right("strong", item)).length;
const oracleRight = fastRight + onlyStrong.length;
const n = paired.length;
const share = (k: number) => (n === 0 ? "—" : `${Math.round((100 * k) / n)}%`);
lines.push("", "## What routing could gain on these items", "");
lines.push(`${n} items answered by both tiers.`, "");
lines.push("| Router | Right | Sent to strong |", "|---|---|---|");
lines.push(`| All fast | ${share(fastRight)} | 0% |`);
lines.push(`| All strong | ${share(strongRight)} | 100% |`);
lines.push(`| Oracle (strong only where fast is wrong and strong is right) | ${share(oracleRight)} | ${share(onlyStrong.length)} |`);
lines.push(
  "",
  `Right only with fast: ${onlyFast.length} (${onlyFast.map((item) => item.id).join(", ") || "none"}). Right only with strong: ${onlyStrong.length} (${onlyStrong.map((item) => item.id).join(", ") || "none"}). Exact McNemar test: p = ${mcnemar(onlyFast.length, onlyStrong.length).toFixed(4)}.`,
  "",
  "A real scorer lands between all-fast and the oracle. The quality target (design note 10) is measured against all-strong on the held-out items, once a scorer exists (slices D1 and D2).",
);

lines.push("", "## Every item", "", "| Item | Set | Kind | Fast | Strong | Fast tokens, time | Strong tokens, time |", "|---|---|---|---|---|---|---|");
for (const item of items) {
  const f = done.get(`fast:${item.id}`);
  const s = done.get(`strong:${item.id}`);
  const mark = (result: TierResult | undefined) => (result === undefined ? "—" : result.right ? "right" : `**wrong** (${result.error ?? (result.got || "no answer")})`);
  const cost = (result: TierResult | undefined) => (result === undefined ? "—" : `${result.outputTokens}, ${(result.ms / 1000).toFixed(1)} s`);
  const kind = item.kind === "ticket" ? "ticket" : item.source.startsWith("gsm8k") ? "GSM8K" : `helpdesk ${item.topic ?? ""} ${item.level ?? ""}`;
  lines.push(`| ${item.id} | ${item.split === "dev" ? "dev" : "held out"} | ${kind} | ${mark(f)} | ${mark(s)} | ${cost(f)} | ${cost(s)} |`);
}
await writeFile(`${values.out}.md`, `${lines.join("\n")}\n`);
console.log(lines.slice(0, lines.indexOf("## Every item")).join("\n"));
console.log(`\nWritten: ${values.out}.md and ${jsonl}`);
