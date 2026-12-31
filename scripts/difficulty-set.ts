/**
 * Builds evals/difficulty.jsonl, the eval set for routing by task difficulty
 * (v1.1, slice D0; design note 10): about 200 items, every one with an exact answer.
 *
 *   node scripts/difficulty-set.ts --gsm8k <path to GSM8K's test.jsonl>
 *
 * - 60 tickets, by id: their labels stay in evals/tickets.jsonl, and they are
 *   answered with the ticket-triage prompt (all three labelled fields right).
 * - 100 GSM8K test problems (MIT, evals/GSM8K-LICENSE): every 13th line of
 *   the official test.jsonl, starting with the first. The file's SHA-256 is
 *   checked, so the same 100 come out every time.
 * - 40 synthetic helpdesk tasks (scripts/evals/helpdesk-tasks.ts).
 *
 * Splits: tickets keep their own; GSM8K alternates dev and held out; the
 * helpdesk tasks alternate within each topic and level, so each split has 10
 * easy and 10 hard. GSM8K is probably in the models' training data, so the
 * synthetic held-out tasks carry the weight.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gsm8kAnswer } from "./evals/answers.ts";
import type { DifficultyItem, Split } from "./evals/difficulty-items.ts";
import { helpdeskTasks } from "./evals/helpdesk-tasks.ts";

const GSM8K_TEST_SHA256 = "3730d312f6e3440559ace48831e51066acaca737f6eabec99bccb9e4b3c39d14";
const EVERY = 13;
const COUNT = 100;

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({ options: { gsm8k: { type: "string" }, out: { type: "string", default: `${root}evals/difficulty.jsonl` } } });
if (values.gsm8k === undefined) throw new Error("--gsm8k <path to GSM8K's test.jsonl> is required");

const gsmRaw = await readFile(values.gsm8k);
const hash = createHash("sha256").update(gsmRaw).digest("hex");
if (hash !== GSM8K_TEST_SHA256) throw new Error(`GSM8K test.jsonl has SHA-256 ${hash}, expected ${GSM8K_TEST_SHA256}`);
const gsmLines = gsmRaw.toString("utf8").split("\n").filter((line) => line.trim() !== "");

const tickets = (await readFile(`${root}evals/tickets.jsonl`, "utf8"))
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as { id: string; split: Split });

const items: DifficultyItem[] = tickets.map((ticket) => ({ id: ticket.id, kind: "ticket", split: ticket.split }));

for (let i = 0; i < COUNT; i++) {
  const line = i * EVERY; // 0-based: lines 1, 14, 27, … of the file
  const row = JSON.parse(gsmLines[line] ?? "null") as { question: string; answer: string } | null;
  if (row === null) throw new Error(`GSM8K test.jsonl has no line ${line + 1}`);
  items.push({
    id: `g${String(line + 1).padStart(4, "0")}`,
    kind: "maths",
    source: `gsm8k-test:${line + 1}`,
    split: i % 2 === 0 ? "dev" : "held_out",
    text: row.question,
    answer: gsm8kAnswer(row.answer),
  });
}

const topics = [...new Set(helpdeskTasks.map((task) => task.topic))];
const seen = new Map<string, number>();
for (const task of helpdeskTasks) {
  const group = `${task.topic}/${task.level}`;
  const n = seen.get(group) ?? 0;
  seen.set(group, n + 1);
  const t = topics.indexOf(task.topic);
  items.push({
    id: task.id,
    kind: "maths",
    source: "synthetic",
    split: (n + t) % 2 === 0 ? "dev" : "held_out",
    text: task.text,
    answer: task.answer,
    topic: task.topic,
    level: task.level,
  });
}

await writeFile(values.out, `${items.map((item) => JSON.stringify(item)).join("\n")}\n`);
const count = (pick: (item: DifficultyItem) => boolean) => items.filter(pick).length;
console.log(
  `Written ${values.out}: ${items.length} items (${count((item) => item.kind === "ticket")} tickets, ${count((item) => item.id.startsWith("g"))} GSM8K, ${count((item) => item.id.startsWith("h-"))} helpdesk); dev ${count((item) => item.split === "dev")}, held out ${count((item) => item.split === "held_out")}`,
);
