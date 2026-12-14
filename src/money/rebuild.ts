/**
 * Resets one day's budget counters from the ledger (ADR 0004: the ledger is the
 * source of truth, the counters a fast copy). `npm run money:rebuild` runs it.
 *
 * For each configured scope (a tenant, and each feature with its own cap) it
 * sets `spent` to the ledger's total and marks every attempt in that total as
 * settled in Valkey (rebuild.lua). The marks stop a double count: a row written
 * before the ledger is read, whose settle lands after the counter is written,
 * would otherwise be counted by both. Holds still in flight with no row yet are
 * left alone; their settles count as usual.
 *
 * Left open, by design: a row written after the ledger read whose settle lands
 * before the counter write is overwritten out of `spent` (it's still in the
 * ledger). Running the rebuild a second time puts it back; the marks make a
 * second run safe.
 */
import type { MoneyConfig } from "../config.ts";
import { scopesFor } from "./budget-store.ts";
import type { BudgetStore, Scope } from "./budget-store.ts";
import type { Ledger } from "./ledger.ts";

export interface RebuiltScope {
  scope: Scope;
  /** The counter before this run, micro-dollars. */
  before: number;
  /** The ledger's total, which the counter is now set to (unless a dry run). */
  ledger: number;
  /** Attempts in that total, each marked settled. */
  attempts: number;
}

export interface RebuildResult {
  scopes: RebuiltScope[];
  /** Tenants with spend in the ledger that the config doesn't know (left alone). */
  unknownTenants: string[];
}

export interface RebuildOptions {
  store: BudgetStore;
  ledger: Ledger;
  money: MoneyConfig;
  /** The UTC day, YYYY-MM-DD. */
  day: string;
  prefix?: string;
  dryRun?: boolean;
}

export async function rebuildBudgets({ store, ledger, money, day, prefix = "fl:", dryRun = false }: RebuildOptions): Promise<RebuildResult> {
  const dayStart = Date.parse(`${day}T00:00:00Z`);
  const attempts = await ledger.attemptsOn(day, money.budgetBasis);
  const scopes: RebuiltScope[] = [];

  for (const [tenant, budget] of Object.entries(money.tenants)) {
    const own = { name: tenant, dailyMicros: budget.dailyMicros };
    const wanted: { scope: Scope | undefined; feature: string | undefined }[] = [
      { scope: scopesFor(prefix, dayStart, own, undefined)[0], feature: undefined },
      ...Object.entries(budget.features).map(([feature, cap]) => ({ scope: scopesFor(prefix, dayStart, own, { name: feature, dailyMicros: cap.dailyMicros })[1], feature })),
    ];
    for (const { scope, feature } of wanted) {
      if (scope === undefined) continue;
      const counted = attempts.filter((attempt) => attempt.tenant === tenant && (feature === undefined || attempt.feature === feature));
      const total = counted.reduce((sum, attempt) => sum + attempt.micros, 0);
      const before = (await store.read(scope.key)).spent;
      if (!dryRun) {
        await store.setSpent(
          scope,
          total,
          counted.map((attempt) => attempt.attemptId),
        );
      }
      scopes.push({ scope, before, ledger: total, attempts: counted.length });
    }
  }
  const unknownTenants = [...new Set(attempts.filter((attempt) => !Object.hasOwn(money.tenants, attempt.tenant)).map((attempt) => attempt.tenant))];
  return { scopes, unknownTenants };
}
