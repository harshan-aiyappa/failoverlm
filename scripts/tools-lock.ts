/**
 * Writes tools.lock.json from the current MCP tool definitions, after a reviewed change to one
 * (ADR 0011, decision 8): the built-in tools and a `prompt.<id>` for each prompt in prompts/ that can
 * be a tool. With --check, writes nothing and fails if the lock is out of date.
 *
 *   npm run tools:lock [-- --check] [-- --prompts other/prompts/]
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { TOOLS_LOCK_FILE, lockProblems, toolDefinitionHashes } from "../src/mcp/lock.ts";
import { promptTools } from "../src/mcp/prompt-tools.ts";
import { loadPrompts } from "../src/prompts/registry.ts";

const { values } = parseArgs({
  options: { check: { type: "boolean", default: false }, prompts: { type: "string", default: fileURLToPath(new URL("../prompts/", import.meta.url)) } },
});
const path = new URL(`../${TOOLS_LOCK_FILE}`, import.meta.url);
const prompts = promptTools(await loadPrompts(values.prompts));
for (const [tool, why] of prompts.skipped) console.log(`${tool} is not an MCP tool: ${why}`);
const current = await toolDefinitionHashes(prompts);
let lock: Record<string, string> = {};
try {
  lock = JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
} catch {
  // No lock yet: everything is new.
}
const problems = lockProblems(current, lock);
if (values.check) {
  if (problems.length > 0) {
    console.error(`${TOOLS_LOCK_FILE} is out of date:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`${TOOLS_LOCK_FILE} matches the ${Object.keys(current).length} tool definitions.`);
} else {
  await writeFile(path, `${JSON.stringify(current, null, 2)}\n`);
  console.log(problems.length === 0 ? `${TOOLS_LOCK_FILE} was already up to date.` : `Wrote ${TOOLS_LOCK_FILE}:\n- ${problems.slice(0, -1).join("\n- ")}`);
}
