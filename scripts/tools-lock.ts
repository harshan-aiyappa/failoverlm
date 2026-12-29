/**
 * Writes tools.lock.json from the current MCP tool definitions, after a reviewed change to one
 * (ADR 0011, decision 8). With --check, writes nothing and fails if the lock is out of date.
 *
 *   npm run tools:lock [-- --check]
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { TOOLS_LOCK_FILE, lockProblems, toolDefinitionHashes } from "../src/mcp/lock.ts";

const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });
const path = new URL(`../${TOOLS_LOCK_FILE}`, import.meta.url);
const current = await toolDefinitionHashes();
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
