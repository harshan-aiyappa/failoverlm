/**
 * In-memory stand-ins for the budget store and the ledger, so the chat handler's
 * money paths can be tested without Valkey or Postgres.
 *
 * The store keeps only what the chat handler's tests need (an atomic,
 * all-or-none reserve and a plain settle): hold expiry and idempotent settles
 * are tested against the real scripts in test/budget-holds.test.ts.
 * Either can be told to fail, to test what happens when a store is down.
 */
import type { BudgetStore } from "../money/budget-store.ts";
import { priceChanged } from "../money/ledger.ts";
import type { AttemptRow, PriceRecord, Ledger } from "../money/ledger.ts";

export interface MemoryBudgetStore extends BudgetStore {
  counters: Map<string, { spent: number; held: number }>;
  /** While true, every call rejects as if Valkey were unreachable. */
  down: boolean;
  settles: { holdId: string; holdMicros: number; actualMicros: number }[];
}

export function createMemoryBudgetStore(): MemoryBudgetStore {
  const counters = new Map<string, { spent: number; held: number }>();
  const settles: MemoryBudgetStore["settles"] = [];
  const of = (key: string) => {
    let counter = counters.get(key);
    if (counter === undefined) {
      counter = { spent: 0, held: 0 };
      counters.set(key, counter);
    }
    return counter;
  };
  const store: MemoryBudgetStore = {
    counters,
    settles,
    down: false,
    async reserve(scopes, hold) {
      unreachable(store);
      const refused = scopes.find((scope) => of(scope.key).spent + of(scope.key).held + hold.micros > scope.capMicros);
      if (refused !== undefined) return { ok: false, refusedBy: refused };
      for (const scope of scopes) of(scope.key).held += hold.micros;
      return { ok: true };
    },
    async settle(scopes, hold, actualMicros) {
      unreachable(store);
      settles.push({ holdId: hold.id, holdMicros: hold.micros, actualMicros });
      for (const scope of scopes) {
        of(scope.key).held -= hold.micros;
        of(scope.key).spent += actualMicros;
      }
      return true;
    },
    async read(key) {
      unreachable(store);
      return { ...of(key) };
    },
    async setSpent(scope, micros) {
      unreachable(store);
      of(scope.key).spent = micros;
    },
    async ping() {
      unreachable(store);
    },
    async close() {},
  };
  return store;
}

export interface MemoryLedger extends Ledger {
  rows: AttemptRow[];
  /** Price ids seen, with their numbers. */
  prices: Map<string, PriceRecord>;
  down: boolean;
}

export function createMemoryLedger(): MemoryLedger {
  const ledger: MemoryLedger = {
    rows: [],
    prices: new Map(),
    down: false,
    async migrate() {},
    async registerPrices(prices) {
      if (ledger.down) throw new Error("connect ECONNREFUSED (memory ledger is down)");
      const problems: string[] = [];
      for (const price of prices) {
        const stored = ledger.prices.get(price.id);
        if (stored === undefined) ledger.prices.set(price.id, { ...price });
        else {
          const problem = priceChanged(stored, price);
          if (problem !== undefined) problems.push(problem);
        }
      }
      return problems;
    },
    async record(row) {
      if (ledger.down) throw new Error("connect ECONNREFUSED (memory ledger is down)");
      if (ledger.rows.some((existing) => existing.attemptId === row.attemptId)) return false;
      ledger.rows.push(row);
      return true;
    },
    async spendByScope(day, basis) {
      const totals = new Map<string, { tenant: string; feature?: string; micros: number }>();
      for (const row of ledger.rows.filter((candidate) => candidate.budgetDay === day)) {
        const micros = basis === "shadow" ? row.shadowMicros : row.costMicros;
        for (const [key, feature] of [
          [row.tenant, undefined],
          [`${row.tenant}/${row.feature}`, row.feature],
        ] as const) {
          const total = totals.get(key) ?? { tenant: row.tenant, ...(feature !== undefined ? { feature } : {}), micros: 0 };
          total.micros += micros;
          totals.set(key, total);
        }
      }
      return [...totals.values()];
    },
    async attemptsOn(day, basis) {
      return ledger.rows
        .filter((row) => row.budgetDay === day)
        .map((row) => ({ attemptId: row.attemptId, tenant: row.tenant, feature: row.feature, micros: basis === "shadow" ? row.shadowMicros : row.costMicros }));
    },
    async ping() {},
    async close() {},
  };
  return ledger;
}

function unreachable(store: { down: boolean }): void {
  if (store.down) throw new Error("Connection is closed. (memory store is down)");
}
