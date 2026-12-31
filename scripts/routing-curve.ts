/**
 * The heuristic scorer's routing curve, offline, from the per-tier table
 * (scripts/measure-routing.ts): every item there was answered by both tiers,
 * so any scorer can be judged without another model call (RouterBench's
 * method). Writes a markdown report next to the table.
 *
 *   node scripts/routing-curve.ts [--table docs/measurements/2026-12-29-routing-tiers.jsonl] [--out <file.md>]
 *
 * Each item is scored on the text the gateway would score: a ticket through a
 * prompt run is scored on its ticket text (the variables, not the template);
 * a maths item, a chat, on its user message, answer instruction included.
 *
 * The threshold in config defaults to 0.5, set by reasoning before any of
 * this was measured. A threshold picked on the dev split is reported on the
 * held-out split, never on the items it was picked from.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { heuristicScore } from "../src/routing/difficulty/heuristic.ts";
import { ANSWER_INSTRUCTION } from "./evals/answers.ts";
import { pointAt, routingCurve } from "./evals/curve.ts";
import type { Curve, CurveItem, CurvePoint } from "./evals/curve.ts";
import { loadDifficultySet } from "./evals/difficulty-items.ts";
import type { DifficultyItem } from "./evals/difficulty-items.ts";
import { mcnemar, wilson } from "./evals/stats.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({
  options: {
    table: { type: "string", default: `${root}docs/measurements/2026-12-29-routing-tiers.jsonl` },
    set: { type: "string", default: `${root}evals/difficulty.jsonl` },
    out: { type: "string" },
    threshold: { type: "string", default: "0.5" },
  },
});
const out = values.out ?? values.table.replace(/routing-tiers\.jsonl$/, "heuristic-curve.md");
if (out === values.table) throw new Error("--out would overwrite the table");
const DEFAULT_THRESHOLD = Number(values.threshold);
/** The flat shadow price the example configs budget on, in micro-dollars per million tokens. */
const SHADOW = { input: 150_000, output: 600_000 };
const NON_ENGLISH = new Set(["t31", "t32", "t33", "t51", "t52", "t53"]);
/** Decision 5's target (ADR 0010). */
const TARGET = { qualityShare: 0.95, maxStrongShare: 0.5, cpt80OfRandom: 2 / 3 };

interface Row {
  id: string;
  tier: "fast" | "strong";
  right: boolean;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  status: number;
  error?: string;
}

const table = (await readFile(values.table, "utf8"))
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as Row);
const set = await loadDifficultySet(values.set);
const tickets = new Map(
  (await readFile(`${root}evals/tickets.jsonl`, "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { id: string; text: string })
    .map((ticket) => [ticket.id, ticket.text]),
);

/** The text the gateway's scorer would read for this item. */
function scoredText(item: DifficultyItem): string {
  if (item.kind === "ticket") {
    const text = tickets.get(item.id);
    if (text === undefined) throw new Error(`no ticket ${item.id}`);
    return text;
  }
  return `${item.text}\n\n${ANSWER_INSTRUCTION}`;
}

const byKey = new Map(table.map((row) => [`${row.id}/${row.tier}`, row]));
const costOf = (row: Row) => (row.inputTokens * SHADOW.input + row.outputTokens * SHADOW.output) / 1_000_000;
interface Scored extends CurveItem {
  item: DifficultyItem;
}
const scored: Scored[] = [];
const missing: string[] = [];
for (const item of set) {
  const fast = byKey.get(`${item.id}/fast`);
  const strong = byKey.get(`${item.id}/strong`);
  if (fast === undefined || strong === undefined) {
    missing.push(item.id);
    continue;
  }
  scored.push({
    item,
    id: item.id,
    score: heuristicScore(scoredText(item)).score,
    fastRight: fast.right,
    strongRight: strong.right,
    fastCost: costOf(fast),
    strongCost: costOf(strong),
    fastMs: fast.ms,
    strongMs: strong.ms,
  });
}
if (scored.length === 0) throw new Error("no item has both tiers in the table yet");

const group = (item: DifficultyItem): string => {
  if (item.kind === "ticket") return NON_ENGLISH.has(item.id) ? "Tickets, Hindi or Kannada" : "Tickets, English";
  if (item.source.startsWith("gsm8k")) return "GSM8K";
  return `Helpdesk maths, ${item.level ?? "?"}`;
};
const GROUPS = ["Tickets, English", "Tickets, Hindi or Kannada", "GSM8K", "Helpdesk maths, easy", "Helpdesk maths, hard"];

const pct = (value: number | undefined, digits = 0) => (value === undefined ? "n/a" : `${(value * 100).toFixed(digits)}%`);
const interval = (k: number, n: number) => {
  const [low, high] = wilson(k, n);
  return `${pct(k / n)} (${pct(low)}–${pct(high)})`;
};
const micro = (value: number) => `${value.toFixed(1)} µ$`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The router at a threshold against all strong: items only one of them got right, and the exact McNemar p. */
function versusStrong(items: readonly Scored[], threshold: number): string {
  let onlyRouter = 0;
  let onlyStrong = 0;
  for (const item of items) {
    const router = item.score >= threshold ? item.strongRight : item.fastRight;
    if (router && !item.strongRight) onlyRouter += 1;
    if (!router && item.strongRight) onlyStrong += 1;
  }
  return `${onlyStrong} only all-strong got right, ${onlyRouter} only the router; McNemar p = ${mcnemar(onlyRouter, onlyStrong).toFixed(3)}`;
}

/** The smallest strong share whose quality reaches the target share of all strong's, on these items. */
function thresholdFor(curve: Curve): CurvePoint | undefined {
  return curve.points.find((point) => point.quality >= TARGET.qualityShare * curve.allStrong - 1e-9);
}

const lines: string[] = [];
const heuristicHash = createHash("sha256")
  .update(await readFile(`${root}src/routing/difficulty/heuristic.ts`))
  .digest("hex")
  .slice(0, 12);
lines.push(
  `# The heuristic scorer's routing curve`,
  "",
  `From [\`${basename(values.table)}\`](${basename(values.table)}): ${scored.length} of ${set.length} items answered by both tiers` +
    (missing.length > 0 ? ` (${missing.length} not yet: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", …" : ""})` : "") +
    `. Scorer: \`src/routing/difficulty/heuristic.ts\` (sha256 ${heuristicHash}…), its weights set before this table existed. ` +
    `Written by \`node scripts/routing-curve.ts\`; no model was called.`,
  "",
  `Random routing recovers the gap in proportion to the strong share: PGR = share, so CPT(x) = x and APGR = 50%. ` +
    `Cost is the flat shadow price (0.15 / 0.60 $ per million tokens), the same for both tiers, so it differs only by tokens.`,
  "",
);

for (const split of ["dev", "held_out"] as const) {
  const items = scored.filter((entry) => entry.item.split === split);
  if (items.length === 0) continue;
  const curve = routingCurve(items);
  const at = pointAt(items, DEFAULT_THRESHOLD);
  const fastRight = items.filter((item) => item.fastRight).length;
  const strongRight = items.filter((item) => item.strongRight).length;
  lines.push(
    `## ${split === "dev" ? "Dev" : "Held out"} (${items.length} items)`,
    "",
    `| | Right answers | Strong share | Mean cost | Mean time |`,
    `|---|---|---|---|---|`,
    `| All fast | ${interval(fastRight, items.length)} | 0% | ${micro(pointAt(items, Infinity).meanCost)} | ${seconds(pointAt(items, Infinity).meanMs)} |`,
    `| All strong | ${interval(strongRight, items.length)} | 100% | ${micro(pointAt(items, -Infinity).meanCost)} | ${seconds(pointAt(items, -Infinity).meanMs)} |`,
    `| Oracle | ${pct(curve.oracle)} | ${pct(items.filter((item) => !item.fastRight && item.strongRight).length / items.length)} | | |`,
    `| **Heuristic at ${DEFAULT_THRESHOLD}** | ${interval(at.right, items.length)} | ${pct(at.strongShare)} | ${micro(at.meanCost)} | ${seconds(at.meanMs)} |`,
    "",
    `- At ${DEFAULT_THRESHOLD}: PGR ${pct(at.pgr)}; ${pct(at.quality / curve.allStrong)} of all-strong's right answers; ${versusStrong(items, DEFAULT_THRESHOLD)}.`,
    `- APGR ${pct(curve.apgr)} (random 50%). CPT(50%) ${pct(curve.cpt50)}, CPT(80%) ${pct(curve.cpt80)} (random: 50% and 80%).`,
  );
  if (split === "held_out") {
    const meets = at.quality >= TARGET.qualityShare * curve.allStrong && at.strongShare <= TARGET.maxStrongShare;
    const cptOk = curve.cpt80 !== undefined && curve.cpt80 <= TARGET.cpt80OfRandom * 0.8;
    lines.push(
      `- Decision 5's target at ${DEFAULT_THRESHOLD}: at least 95% of all-strong's right answers with no more than 50% on strong: **${meets ? "met" : "not met"}**; ` +
        `CPT(80%) no more than ⅔ of random's (53%): **${cptOk ? "met" : "not met"}**.`,
    );
  }
  lines.push("");
}

// A threshold picked on dev, judged on held out.
const dev = scored.filter((entry) => entry.item.split === "dev");
const heldOut = scored.filter((entry) => entry.item.split === "held_out");
if (dev.length > 0 && heldOut.length > 0) {
  const picked = thresholdFor(routingCurve(dev));
  if (picked !== undefined) {
    const there = pointAt(heldOut, picked.threshold);
    const heldCurve = routingCurve(heldOut);
    lines.push(
      `## A threshold picked on dev`,
      "",
      `The lowest strong share reaching 95% of all-strong's right answers on dev is at threshold ${picked.threshold === Infinity ? "∞ (none strong)" : picked.threshold}: ` +
        `${pct(picked.strongShare)} strong on dev. On held out it sends ${pct(there.strongShare)} strong and gets ${interval(there.right, heldOut.length)} right, ` +
        `${pct(there.quality / heldCurve.allStrong)} of all strong's (${versusStrong(heldOut, picked.threshold)}).`,
      "",
    );
  }
}

lines.push(`## By group, at ${DEFAULT_THRESHOLD}`, "", `| Group | Items | Sent strong | Right: router | Right: all fast | Right: all strong | Mean score |`, `|---|---|---|---|---|---|---|`);
for (const name of GROUPS) {
  const items = scored.filter((entry) => group(entry.item) === name);
  if (items.length === 0) continue;
  const strong = items.filter((item) => item.score >= DEFAULT_THRESHOLD);
  const router = items.filter((item) => (item.score >= DEFAULT_THRESHOLD ? item.strongRight : item.fastRight)).length;
  const mean = items.reduce((sum, item) => sum + item.score, 0) / items.length;
  lines.push(
    `| ${name} | ${items.length} | ${strong.length} | ${router} | ${items.filter((item) => item.fastRight).length} | ${items.filter((item) => item.strongRight).length} | ${mean.toFixed(2)} |`,
  );
}
lines.push("");

for (const split of ["dev", "held_out"] as const) {
  const items = scored.filter((entry) => entry.item.split === split);
  if (items.length === 0) continue;
  lines.push(`## The curve, ${split === "dev" ? "dev" : "held out"}`, "", `| Threshold | Strong share | Right answers | PGR | Mean cost |`, `|---|---|---|---|---|`);
  for (const point of routingCurve(items).points) {
    lines.push(`| ${point.threshold === Infinity ? "∞" : point.threshold.toFixed(3)} | ${pct(point.strongShare)} | ${pct(point.quality)} | ${pct(point.pgr)} | ${micro(point.meanCost)} |`);
  }
  lines.push("");
}

await writeFile(out, `${lines.join("\n")}\n`);
console.log(`${scored.length} items scored; wrote ${out}`);
