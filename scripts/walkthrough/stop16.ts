/**
 * Walkthrough, Stop 16 (evaluation): what 40 labelled tickets can and can't
 * show, what the two open labels are worth, and which prompt versions a
 * config can serve on models nobody evaluated them on.
 *
 *   node scripts/walkthrough/stop16.ts
 *
 * No Docker, no Ollama: it reads the repo's measurements, configs and test
 * set, and the statistics in scripts/evals/stats.ts. Whether a rerun gives the
 * same answers needs Ollama: run `npm run eval:prompts -- --prompts
 * ticket-triage@3 --out <file>` twice and compare the "Every case" tables.
 */
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { mcnemar, wilson } from "../evals/stats.ts";
import { createRedactor } from "../../src/security/redact.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const pct = (x: number) => `${Math.round(100 * x)}%`;

console.log("== 1. How wide 80% right is, by test-set size (95% Wilson interval)");
for (const n of [12, 40, 100, 250, 400, 1_000]) {
  const [low, high] = wilson(Math.round(0.8 * n), n);
  console.log(`  ${String(n).padStart(5)} tickets → ${pct(low)}–${pct(high)} (±${Math.round((100 * (high - low)) / 2)} points)`);
}
console.log("");

console.log("== 2. The smallest win a paired comparison can show (exact McNemar, p < 0.05)");
for (const broke of [0, 1, 2, 3]) {
  let fixed = broke;
  while (mcnemar(broke, fixed) >= 0.05) fixed += 1;
  console.log(`  a new version that breaks ${broke} ticket(s) must fix at least ${fixed} (p = ${mcnemar(broke, fixed).toFixed(3)})`);
}
console.log("  the 9 Dec comparisons, on mistral:");
for (const [label, a, b] of [["triage v1 → v2", 0, 1], ["triage v2 → v3", 3, 3], ["sentiment v1 → v2", 2, 8]] as const) {
  console.log(`    ${label.padEnd(18)} broke ${a}, fixed ${b} → p = ${mcnemar(a, b).toFixed(3)}`);
}
console.log("");

console.log("== 3. The two labels changed at checkpoint 2 (t04, t06: negative → neutral, as the README's rule reads), on the 9 Dec results");
const report = await readFile(`${root}docs/measurements/2026-12-09-prompts-mistral.md`, "utf8");
const casesOf = (key: string) => {
  const start = report.indexOf(`### ${key}`);
  const block = report.slice(start, report.indexOf("\n### ", start + 4) === -1 ? undefined : report.indexOf("\n### ", start + 4));
  return new Map([...block.matchAll(/^\| (t\d+) \| ([^|]+) \| ([^|]+) \|/gm)].map((m) => [m[1] ?? "", { label: (m[2] ?? "").trim(), output: (m[3] ?? "").trim() }]));
};
for (const key of ["ticket-sentiment@1", "ticket-sentiment@2"]) {
  const cases = casesOf(key);
  const right = (relabel: boolean) =>
    [...cases].filter(([id, c]) => c.output === (relabel && (id === "t04" || id === "t06") ? "neutral" : c.label)).length;
  console.log(`  ${key}: said ${cases.get("t04")?.output} on t04 and ${cases.get("t06")?.output} on t06 · right with the old labels ${right(false)}/40 · with the new ${right(true)}/40`);
}
console.log("  both versions said negative on both, so v1 against v2 doesn't move; v2's own instruction says a calm outage report is neutral");
const labelled = (await readFile(`${root}evals/tickets.jsonl`, "utf8")).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as { id: string; sentiment?: string });
console.log(`  evals/tickets.jsonl now: t04 ${labelled.find((t) => t.id === "t04")?.sentiment}, t06 ${labelled.find((t) => t.id === "t06")?.sentiment} (a reviewed change, recorded in evals/README.md)\n`);

console.log("== 4. What the test set holds since checkpoint 2");
const tickets = (await readFile(`${root}evals/tickets.jsonl`, "utf8")).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as { text: string; split: string; personal_data?: string[] });
const withPersonalData = tickets.filter((ticket) => createRedactor().redact(ticket.text) !== ticket.text).length;
const marked = tickets.filter((ticket) => (ticket.personal_data?.length ?? 0) > 0).length;
console.log(`  held out (written after every prompt version, never tuned on): ${tickets.filter((ticket) => ticket.split === "held_out").length} of ${tickets.length}`);
console.log(`  with synthetic personal data the gateway redacts: ${withPersonalData} of ${tickets.length} (${marked} marked personal_data; the report scores them apart)`);
const nonEnglish = tickets.filter((ticket) => /[ऀ-ॿಀ-೿]/.test(ticket.text)).length;
console.log(`  not in English: ${nonEnglish} of ${tickets.length}`);
const evalScript = await readFile(`${root}scripts/eval-prompts.ts`, "utf8");
console.log(`  the machine in the report comes from os.cpus(): ${evalScript.includes("cpus()[0]")}; the hard-coded "Apple M4" is gone: ${!evalScript.includes('"Apple M4"')}\n`);

console.log("== 5. Prompt versions a config can serve, on models nobody evaluated them on");
const evaluated = new Set<string>();
for (const file of await readdir(`${root}docs/measurements`)) {
  const prompts = /^\d{4}-\d\d-\d\d-prompts-(.+)\.md$/.exec(file);
  if (prompts !== null) {
    const text = await readFile(`${root}docs/measurements/${file}`, "utf8");
    for (const [, key] of text.matchAll(/^\| (ticket-[a-z]+@\d+) \| (?:extract|classify|summarise) \|/gm)) evaluated.add(`${key}|${prompts[1]}`);
  }
  if (file.endsWith("-cost-quality.json")) {
    const data = JSON.parse(await readFile(`${root}docs/measurements/${file}`, "utf8")) as { prompt: string; points: { name: string }[] };
    for (const point of data.points) evaluated.add(`${data.prompt}|${point.name}`);
  }
}
const config = JSON.parse(await readFile(`${root}config/failoverlm.example.json`, "utf8")) as {
  routes: Record<string, { targets: { provider: string; model: string }[] }>;
  prompts: Record<string, { version: number; canary?: { version: number } }>;
};
for (const [id, pin] of Object.entries(config.prompts)) {
  for (const version of [pin.version, ...(pin.canary !== undefined ? [pin.canary.version] : [])]) {
    const key = `${id}@${version}`;
    for (const [route, { targets }] of Object.entries(config.routes)) {
      if (route === "test") continue;
      const marks = targets.map((target) => `${target.model}${evaluated.has(`${key}|${target.model.replace(/:latest$/, "")}`) ? " ✓" : " ✗"}`);
      console.log(`  ${key.padEnd(20)} on ${route.padEnd(12)} ${marks.join(" → ")}`);
    }
  }
}
console.log("  ✓ evaluated on that model · ✗ never; and no eval runs a chain, so an answer begun on one model and finished on the next is never scored");
console.log("  the rule since checkpoint 2: a pin moves only after the version has run on every model its routes reach");
console.log("  (npm run eval:prompts -- --route <name> runs the Ollama ones and lists the rest as not run here)");
