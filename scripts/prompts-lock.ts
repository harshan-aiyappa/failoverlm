/**
 * Releases prompt versions: adds every draft under prompts/ to
 * prompts/prompts.lock.json with its sha-256. Never rewrites an entry: a
 * released prompt that changed stops this with an error, because the change
 * belongs in a new version.
 *
 *   npm run prompts:lock              release every draft
 *   npm run prompts:lock -- --check   list drafts and changes, write nothing (exit 1 if any)
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LOCK_FILE, PromptError, loadPrompts, promptKey } from "../src/prompts/registry.ts";

const dir = fileURLToPath(new URL("../prompts/", import.meta.url));
const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });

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
