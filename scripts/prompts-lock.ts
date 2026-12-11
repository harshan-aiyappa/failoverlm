/**
 * Releases prompt versions: adds every draft under prompts/ to
 * prompts/prompts.lock.json with its sha-256. Never rewrites an entry: a
 * released prompt that changed stops this with an error, because the change
 * belongs in a new version.
 *
 *   npm run prompts:lock                            release every draft
 *   npm run prompts:lock -- --check                 list drafts and changes, write nothing (exit 1 if any)
 *   npm run prompts:lock -- --grows-from origin/main   fail if the lock lost or changed an entry since that commit
 *
 * The last is CI's check (checkpoint 2): a hand edit to the lock can make a
 * changed prompt look released, and only a comparison with the lock as it was
 * catches that. Entries may be added, never removed or changed.
 */
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LOCK_FILE, PromptError, loadPrompts, lockShrinkage, promptKey } from "../src/prompts/registry.ts";

const dir = fileURLToPath(new URL("../prompts/", import.meta.url));
const { values } = parseArgs({ options: { check: { type: "boolean", default: false }, "grows-from": { type: "string" } } });

const base = values["grows-from"];
if (base !== undefined) {
  if (!/^[A-Za-z0-9._/~^-]{1,200}$/.test(base)) {
    console.error(`--grows-from takes a git ref like origin/main (got "${base}")`);
    process.exit(1);
  }
  let before: Record<string, string> = {};
  try {
    before = JSON.parse(execFileSync("git", ["show", `${base}:prompts/${LOCK_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as Record<string, string>;
  } catch {
    console.log(`No ${LOCK_FILE} at ${base}: nothing to compare against.`);
    process.exit(0);
  }
  const now = JSON.parse(await readFile(join(dir, LOCK_FILE), "utf8")) as Record<string, string>;
  const lost = lockShrinkage(before, now);
  if (lost.length > 0) {
    console.error(`${LOCK_FILE} must only grow, but since ${base}:\n${lost.map((problem) => `  - ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${LOCK_FILE} only grew since ${base}: ${Object.keys(now).length - Object.keys(before).length} new entr${Object.keys(now).length - Object.keys(before).length === 1 ? "y" : "ies"}.`);
  process.exit(0);
}

let registry;
try {
  registry = await loadPrompts(dir);
} catch (error) {
  if (error instanceof PromptError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
const drafts = registry.all().filter((prompt) => !prompt.released);
if (drafts.length === 0) {
  console.log("Every prompt is released; nothing to do.");
  process.exit(0);
}
if (values.check) {
  console.log(`Drafts, not released yet: ${drafts.map(promptKey).join(", ")}`);
  process.exit(1);
}
const path = join(dir, LOCK_FILE);
let lock: Record<string, string> = {};
try {
  lock = JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
} catch {
  // No lock yet: this is the first release.
}
for (const prompt of drafts) lock[promptKey(prompt)] = prompt.sha256;
const sorted = Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })));
await writeFile(path, `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`Released: ${drafts.map(promptKey).join(", ")}`);
