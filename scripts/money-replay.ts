/**
 * Writes ledger rows that only reached the log back into Postgres.
 *
 *   npm run money:replay -- --log gateway.log
 *   npm run money:replay -- --log gateway.log --dry-run      (show, change nothing)
 *   npm run gateway | tee gateway.log                        (how a log file comes about)
 *
 * When Postgres was unreachable, the gateway logged each attempt's row as
 * `ledger_write_failed` and still settled the budget counters. The rebuild
 * (npm run money:rebuild) resets counters from the ledger only, so run this
 * first, then the rebuild for each day it lists. Safe to run twice: a row the
 * ledger already has is left as it is.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DATABASE_URL_ENV } from "../src/config.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";
import { rowsFromLog } from "../src/money/replay.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const { values } = parseArgs({
  options: {
    log: { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});
if (values.log === undefined) {
  console.error("Name the gateway's log: npm run money:replay -- --log gateway.log");
  process.exit(1);
}

const { rows, unreadable } = rowsFromLog(await readFile(values.log, "utf8"));
for (const { line, problem } of unreadable) console.error(`line ${line}: a ledger_write_failed line that can't be read back (${problem})`);
console.log(`${rows.length} row${rows.length === 1 ? "" : "s"} in ${values.log} never reached the ledger.`);
const days = [...new Set(rows.map((row) => row.budgetDay))].sort();
for (const day of days) {
  const ofDay = rows.filter((row) => row.budgetDay === day);
  const sum = (pick: (row: (typeof rows)[number]) => number) => ofDay.reduce((total, row) => total + pick(row), 0);
  const tenants = [...new Set(ofDay.map((row) => row.tenant))].sort().join(", ");
  console.log(`  ${day}: ${ofDay.length} row${ofDay.length === 1 ? "" : "s"} (${tenants}); cost ${sum((row) => row.costMicros)} µ$, shadow ${sum((row) => row.shadowMicros)} µ$`);
}
if (rows.length === 0 || values["dry-run"]) process.exit(unreadable.length > 0 ? 1 : 0);

if (!process.env[DATABASE_URL_ENV]) {
  console.error(`${DATABASE_URL_ENV} is not set (docker compose up -d, then see .env.example)`);
  process.exit(1);
}
const ledger = createPostgresLedger({ url: process.env[DATABASE_URL_ENV] ?? "" });
try {
  await ledger.migrate();
  let written = 0;
  for (const row of rows) if (await ledger.record(row)) written += 1;
  console.log(`Written: ${written}. Already in the ledger: ${rows.length - written}.`);
  console.log(`Now reset the counters from the ledger: ${days.map((day) => `npm run money:rebuild -- --day ${day}`).join(" ; ")}`);
} finally {
  await ledger.close();
}
if (unreadable.length > 0) process.exit(1);
