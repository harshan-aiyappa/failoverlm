/**
 * Measures the clean-join rate with real models, through the real gateway:
 * how often an answer continued by another model reads as one answer at the
 * join.
 *
 * The join set: 6 prompts. Each one's answer is first recorded from mistral
 * (temperature 0). Then, for each continuing model and method, the fake
 * provider streams that answer through the gateway and breaks at 25%, 50% and
 * 75% of it, and the model continues it through Ollama. What the client
 * received is split at the failover: the seen text and the continuation.
 *
 * The join is checked by the rules in scripts/joins/join-rules.ts (tested in
 * test/join-rules.test.ts), which are independent of the join cleaner. Every join is written to a file for a human spot check, because rules miss
 * things (a continuation that contradicts the first half, for example).
 *
 *   npm run measure:joins
 *   npm run measure:joins -- --models mistral,llama3 --out /tmp/joins.md
 *
 * Needs Ollama on this machine with the models pulled. Local, free, slow:
 * about 5–10 minutes for the default set on an Apple M4.
 */
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { createHealth } from "../src/routing/health.ts";
import { cleanJoin } from "../src/stream/join-cleaner.ts";
import { startFakeProvider, tokenize } from "../src/testing/fake-provider.ts";
import { estimateTokens } from "../src/usage.ts";
import { joinProblems } from "./joins/join-rules.ts";

const OLLAMA = "http://localhost:11434/v1";
const today = new Date().toISOString().slice(0, 10);
const { values } = parseArgs({
  options: {
    models: { type: "string", default: "mistral,llama3,deepseek-coder:6.7b" },
    source: { type: "string", default: "mistral" },
    out: { type: "string", default: fileURLToPath(new URL(`../docs/measurements/${today}-joins.md`, import.meta.url)) },
  },
});
const MODELS = (values.models ?? "").split(",").filter(Boolean);
const METHODS = ["prefill", "instruction"] as const;
const CUTS = [0.25, 0.5, 0.75];
const PROMPTS = [
  "Explain in five sentences how a circuit breaker protects a service that calls an unreliable API.",
  "List four ways to make a web page load faster, one line each.",
  "Describe in one paragraph how a refrigerator keeps food cold.",
  "Give three tips for writing clear error messages, as a numbered list.",
  "Explain what a database index is to a new developer, in about 80 words.",
  "Write a short paragraph on why the monsoon matters to farmers in India.",
];

// ---- The run ----

async function ollamaUp(): Promise<string[]> {
  const res = await fetch(`${OLLAMA}/models`).catch(() => undefined);
  if (res === undefined || !res.ok) throw new Error(`Ollama is not answering at ${OLLAMA}; start it with: ollama serve`);
  const body = (await res.json()) as { data: { id: string }[] };
  return body.data.map((model) => model.id);
}

async function recordAnswer(prompt: string): Promise<string> {
  const res = await fetch(`${OLLAMA}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: values.source, temperature: 0, max_tokens: 160, messages: [{ role: "user", content: prompt }] }),
  });
  if (!res.ok) throw new Error(`recording the answer failed: HTTP ${res.status}`);
  const body = (await res.json()) as { choices: { message: { content: string } }[] };
  return body.choices[0]?.message.content.trim() ?? "";
}

const installed = await ollamaUp();
const missing = [values.source ?? "", ...MODELS].filter((model) => !installed.some((id) => id === model || id === `${model}:latest`));
if (missing.length > 0) throw new Error(`not pulled in Ollama: ${missing.join(", ")} (ollama pull <name>)`);

console.log(`Recording ${PROMPTS.length} answers from ${values.source}…`);
const answers: string[] = [];
for (const prompt of PROMPTS) answers.push(await recordAnswer(prompt));

const fake = await startFakeProvider();
const routes: Record<string, unknown> = {};
for (const model of MODELS) {
  for (const method of METHODS) {
    routes[`${model}/${method}`] = {
      deadlineMs: 300_000,
      targets: [
        { provider: "fake", model: "source", continuation: "prefill" },
        { provider: "ollama", model, continuation: method },
      ],
    };
  }
}
const config = parseConfig(
  {
    providers: {
      fake: { baseUrl: fake.baseUrl },
      ollama: { baseUrl: OLLAMA, firstTokenTimeoutMs: 120_000, tokenGapTimeoutMs: 30_000 },
    },
    routes,
  },
  {},
);
// Breakers never trip here: the source dies on purpose every time, and a breaker that opened would
// send requests straight to the continuing model, which measures the breaker, not the join.
const gateway = createGatewayServer({
  config,
  log: () => undefined,
  chat: createChatHandler({ env: {}, health: createHealth({ minCalls: Number.MAX_SAFE_INTEGER }) }),
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;

interface Join {
  model: string;
  method: string;
  prompt: number;
  cut: number;
  seen: string;
  continuation: string;
  problems: string[];
}
const joins: Join[] = [];

for (const model of MODELS) {
  for (const method of METHODS) {
    process.stdout.write(`${model} by ${method}: `);
    for (const [index, prompt] of PROMPTS.entries()) {
      const answer = answers[index] ?? "";
      const tokens = tokenize(answer);
      for (const cut of CUTS) {
        const after = Math.max(2, Math.round(tokens.length * cut));
        fake.reset(); // no scenario left over from an earlier case
        fake.script("source", { text: answer, failAfterTokens: after, failMode: "error-event", tokenDelayMs: 2 });
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: `${model}/${method}`,
            stream: true,
            temperature: 0,
            // Room for about 40 tokens of continuation: enough to judge the join.
            max_tokens: estimateTokens(tokens.slice(0, after).join("")) + 40,
            messages: [{ role: "user", content: prompt }],
          }),
        });
        let text = "";
        let seenChars: number | undefined;
        for (const block of (await res.text()).split("\n\n")) {
          const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
          if (data === undefined || data === "[DONE]") continue;
          const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; failover?: { seenChars: number } };
          if (chunk.failover !== undefined) seenChars = chunk.failover.seenChars;
          text += chunk.choices?.[0]?.delta?.content ?? "";
        }
        const seen = text.slice(0, seenChars ?? text.length);
        const continuation = seenChars === undefined ? "" : text.slice(seenChars);
        const problems = seenChars === undefined ? ["no failover"] : joinProblems(seen, continuation, `${prompt}\n${seen}`);
        joins.push({ model, method, prompt: index + 1, cut, seen, continuation, problems });
        process.stdout.write(problems.length === 0 ? "." : "x");
      }
    }
    process.stdout.write("\n");
  }
}
gateway.closeAllConnections();
gateway.close();
await fake.close();

// ---- Report ----

const placeholder = cleanJoin("It monitors the", "health").ok && cleanJoin("It monitors the", "health").text === "health";
const cleaner = placeholder ? "pass-through placeholder (exercise 3 not written yet)" : "src/stream/join-cleaner.ts";
const rate = (rows: Join[]) => `${rows.filter((join) => join.problems.length === 0).length} / ${rows.length}`;
const table = [
  "| Continuing model | Prefill | Instruction |",
  "|---|---|---|",
  ...MODELS.map(
    (model) =>
      `| ${model} | ${rate(joins.filter((join) => join.model === model && join.method === "prefill"))} | ${rate(joins.filter((join) => join.model === model && join.method === "instruction"))} |`,
  ),
  `| **All** | **${rate(joins.filter((join) => join.method === "prefill"))}** | **${rate(joins.filter((join) => join.method === "instruction"))}** |`,
];
const counts = joins.flatMap((join) => join.problems).reduce<Record<string, number>>((all, problem) => ({ ...all, [problem]: (all[problem] ?? 0) + 1 }), {});
const problemLine = `Problems found: ${Object.entries(counts).map(([problem, count]) => `${problem} ${count}`).join(", ") || "none"}`;
const show = (text: string) => JSON.stringify(text).slice(1, -1).replaceAll("|", "\\|");
const lines = [
  `# Clean joins, ${today}`,
  "",
  `Source answers: ${values.source}, temperature 0. Cuts at 25%, 50% and 75% of each answer; ${PROMPTS.length} prompts.`,
  `Continuing models through Ollama on this machine, temperature 0. Join cleaner: ${cleaner}.`,
  "Generated by `npm run measure:joins`. Rules: scripts/joins/join-rules.ts. `⟦|⟧` marks the join.",
  "",
  ...table,
  "",
  problemLine,
  "",
  "## Every join, for a spot check",
  "",
  "| Model | Method | Prompt | Cut | Join | Rules flagged |",
  "|---|---|---|---|---|---|",
  ...joins.map(
    (join) =>
      `| ${join.model} | ${join.method} | ${join.prompt} | ${join.cut * 100}% | …${show(join.seen.slice(-40))}⟦\\|⟧${show(join.continuation.slice(0, 40))}… | ${join.problems.join(", ") || "—"} |`,
  ),
  "",
];
const out = values.out ?? "";
await mkdir(dirname(out), { recursive: true });
await writeFile(out, lines.join("\n"));
console.log(`\nJoin cleaner: ${cleaner}\n\n${table.join("\n")}\n\n${problemLine}\nDetails: ${out}`);
