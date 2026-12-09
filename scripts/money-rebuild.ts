/**
 * Resets the budget counters in Valkey from the ledger in Postgres: the ledger
 * is the source of truth, the counters a fast copy (ADR 0004).
 *
 *   npm run money:rebuild -- --config config/failoverlm.budgets.example.json
 *   npm run money:rebuild -- --config … --day 2026-12-09      (default: today, UTC)
 *   npm run money:rebuild -- --config … --dry-run             (show, change nothing)
 *
 * Use it after Valkey lost its data, or after a crash between a ledger write
 * and its settle left a counter short. Only `spent` is set; holds in flight are
 * left alone. A settle that lands between the ledger read and the write here
 * can be lost from the counter (it's still in the ledger), so run it when
 * traffic is quiet, or run it twice.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, DATABASE_URL_ENV, VALKEY_URL_ENV, loadConfig } from "../src/config.ts";
import { createValkeyBudgetStore, scopesFor, utcDay } from "../src/money/budget-store.ts";
import { createPostgresLedger } from "../src/money/ledger.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const { values } = parseArgs({
  options: {
    config: { type: "string", default: `${root}config/failoverlm.budgets.example.json` },
    day: { type: "string", default: utcDay(Date.now()) },
    "dry-run": { type: "boolean", default: false },
  },
});
const day = values.day;
const dayStart = Date.parse(`${day}T00:00:00Z`);
if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(dayStart) || utcDay(dayStart) !== day) {
  console.error(`--day must be a real date like 2026-12-09 (got ${day})`);
  process.exit(1);
}

let config;
try {
  config = await loadConfig(values.config, process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`Config ${values.config} is not usable:\n${error.problems.map((problem) => `  - ${problem}`).join("\n")}`);
    process.exit(1);
  }
  throw error;
}
const money = config.money;
if (money === undefined) {
  console.error(`Config ${values.config} has no budgets (no "money" section): nothing to rebuild.`);
  process.exit(1);
}

const store = createValkeyBudgetStore({ url: process.env[VALKEY_URL_ENV] ?? "" });
const ledger = createPostgresLedger({ url: process.env[DATABASE_URL_ENV] ?? "" });
try {
  await store.ping();
  const spend = await ledger.spendByScope(day, money.budgetBasis);
  const rows: string[][] = [["scope", "counter before", "ledger", "change"]];

  for (const [tenant, budget] of Object.entries(money.tenants)) {
    const features = Object.entries(budget.features);
    const scopes = [
      { scope: scopesFor("fl:", dayStart, { name: tenant, dailyMicros: budget.dailyMicros }, undefined)[0], feature: undefined },
      ...features.map(([feature, cap]) => ({
        scope: scopesFor("fl:", dayStart, { name: tenant, dailyMicros: budget.dailyMicros }, { name: feature, dailyMicros: cap.dailyMicros })[1],
        feature,
      })),
    ];
    for (const { scope, feature } of scopes) {
      if (scope === undefined) continue;
      const truth = spend.find((entry) => entry.tenant === tenant && entry.feature === feature)?.micros ?? 0;
      const before = await store.read(scope.key);
      if (!values["dry-run"] && before.spent !== truth) await store.setSpent(scope, truth);
      rows.push([scope.label, String(before.spent), String(truth), before.spent === truth ? "—" : `${truth - before.spent > 0 ? "+" : ""}${truth - before.spent}`]);
    }
  }
  const unknown = [...new Set(spend.filter((entry) => !Object.hasOwn(money.tenants, entry.tenant)).map((entry) => entry.tenant))];

  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0))) ?? [];
  console.log(`Budget counters for ${day} (UTC), on the ${money.budgetBasis} basis, in micro-dollars${values["dry-run"] ? " (dry run: nothing changed)" : ""}:\n`);
  for (const row of rows) console.log(row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  "));
  if (unknown.length > 0) console.log(`\nIn the ledger but not in this config (left alone): ${unknown.join(", ")}`);
} finally {
  await store.close();
  await ledger.close();
}
