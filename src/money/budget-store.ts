/**
 * Budget counters in Valkey: per scope (a tenant's day, a feature's day) a hash
 * with `spent` and `held`, in integer micro-dollars.
 *
 * Both writes are Lua scripts, so each runs atomically on the server:
 * - reserve.lua: `spent + held + hold ≤ cap` for every scope, then hold it in
 *   all of them, or in none.
 * - settle.lua: release the hold and add what the attempt really spent.
 * Making them crash-safe and idempotent is exercise 4; the spec is
 * test/budget-holds.test.ts.
 *
 * The counters are a fast copy. The ledger in Postgres is the source of truth,
 * and `npm run money:rebuild` resets `spent` from it.
 *
 * Commands fail fast when Valkey is unreachable (no offline queue, a short
 * timeout): the caller decides what that means (src/money/money.ts).
 */
import { readFileSync } from "node:fs";
import { Valkey } from "iovalkey";

/** One budget a hold is counted against. */
export interface Scope {
  /** The Valkey key of its hash. */
  key: string;
  capMicros: number;
  /** For messages and logs: "tenant acme", "feature acme/search". */
  label: string;
  /** When the counters may be dropped: two days after the scope's day ends. */
  keyExpiresAtMs: number;
}

export interface HoldRequest {
  id: string;
  micros: number;
  nowMs: number;
  /** If it's never settled (a crashed request), it stops counting at this time. */
  expiresAtMs: number;
}

export type ReserveResult = { ok: true } | { ok: false; refusedBy: Scope };

export interface BudgetStore {
  reserve(scopes: readonly Scope[], hold: HoldRequest): Promise<ReserveResult>;
  /** Releases the hold and adds `actualMicros`. True if this call counted, false if the hold was already settled. */
  settle(scopes: readonly Scope[], hold: { id: string; micros: number }, actualMicros: number, nowMs: number): Promise<boolean>;
  read(key: string): Promise<{ spent: number; held: number }>;
  /** Sets `spent` (from the ledger); `held` is left alone. */
  setSpent(scope: Scope, micros: number): Promise<void>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const RESERVE_LUA = readFileSync(new URL("./lua/reserve.lua", import.meta.url), "utf8");
const SETTLE_LUA = readFileSync(new URL("./lua/settle.lua", import.meta.url), "utf8");
const DAY_MS = 86_400_000;

/** The UTC day a time falls in, as YYYY-MM-DD. A hold counts in the day it was reserved. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The start of the next UTC day: when a daily budget resets. */
export function nextUtcMidnight(ms: number): number {
  return (Math.floor(ms / DAY_MS) + 1) * DAY_MS;
}

/**
 * The scopes a request is counted against: its tenant, and its feature if that
 * feature has a cap of its own. Names are `[a-z0-9_-]` (config.ts), so `:` can't
 * appear inside one; `t:` and `f:` keep a tenant's keys apart from a feature's.
 */
export function scopesFor(
  prefix: string,
  dayMs: number,
  tenant: { name: string; dailyMicros: number },
  feature: { name: string; dailyMicros: number } | undefined,
): Scope[] {
  const day = utcDay(dayMs);
  const keyExpiresAtMs = nextUtcMidnight(dayMs) + 2 * DAY_MS;
  const scopes: Scope[] = [{ key: `${prefix}budget:${day}:t:${tenant.name}`, capMicros: tenant.dailyMicros, label: `tenant ${tenant.name}`, keyExpiresAtMs }];
  if (feature !== undefined) {
    scopes.push({
      key: `${prefix}budget:${day}:f:${tenant.name}:${feature.name}`,
      capMicros: feature.dailyMicros,
      label: `feature ${tenant.name}/${feature.name}`,
      keyExpiresAtMs,
    });
  }
  return scopes;
}

/** When the scripts' keys may go: the day's counters and every key derived from them (exercise 4). */
function keysExpireAt(scopes: readonly Scope[]): number {
  return Math.max(...scopes.map((scope) => scope.keyExpiresAtMs));
}

type ScriptCall = (numKeys: number, ...keysAndArgs: (string | number)[]) => Promise<unknown>;
interface Scripted {
  reserveHold: ScriptCall;
  settleHold: ScriptCall;
}

export interface ValkeyBudgetStoreOptions {
  url: string;
  /** Milliseconds before a command counts as failed. Default 250. */
  commandTimeoutMs?: number;
}

export function createValkeyBudgetStore({ url, commandTimeoutMs = 250 }: ValkeyBudgetStoreOptions): BudgetStore {
  const client = new Valkey(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: commandTimeoutMs,
  });
  // Without a listener, a lost connection is an unhandled 'error' event. Failures reach callers as rejected commands.
  client.on("error", () => {});
  /** Keys this process has already given an expiry, so the hot path is one round trip. Forgotten on reconnect (Valkey may have restarted empty). */
  const expirySet = new Set<string>();
  client.on("ready", () => expirySet.clear());
  // EVALSHA, falling back to EVAL once if the server doesn't have the script cached (after a restart).
  client.defineCommand("reserveHold", { lua: RESERVE_LUA });
  client.defineCommand("settleHold", { lua: SETTLE_LUA });
  const scripted = client as unknown as Scripted;

  return {
    async reserve(scopes, hold) {
      const keys = scopes.map((scope) => scope.key);
      const caps = scopes.map((scope) => scope.capMicros);
      const refused = Number(await scripted.reserveHold(keys.length, ...keys, hold.id, hold.micros, hold.nowMs, hold.expiresAtMs, keysExpireAt(scopes), ...caps));
      if (refused === 0) {
        // Housekeeping, not part of the decision: old days' counters go away by themselves.
        // Exercise 4 moves this into reserve.lua (every key it writes gets ARGV[5]); then this goes.
        const fresh = scopes.filter((scope) => !expirySet.has(scope.key));
        if (fresh.length > 0) {
          const expire = client.pipeline();
          for (const scope of fresh) expire.pexpireat(scope.key, scope.keyExpiresAtMs);
          await expire.exec();
          for (const scope of fresh) expirySet.add(scope.key);
        }
        return { ok: true };
      }
      const scope = scopes[refused - 1];
      if (scope === undefined) throw new Error(`reserve.lua returned ${refused} for ${scopes.length} scopes`);
      return { ok: false, refusedBy: scope };
    },

    async settle(scopes, hold, actualMicros, nowMs) {
      const keys = scopes.map((scope) => scope.key);
      return Number(await scripted.settleHold(keys.length, ...keys, hold.id, hold.micros, actualMicros, nowMs, keysExpireAt(scopes))) === 1;
    },

    async read(key) {
      const [spent, held] = await client.hmget(key, "spent", "held");
      return { spent: Number(spent ?? 0), held: Number(held ?? 0) };
    },

    async setSpent(scope, micros) {
      await client.pipeline().hset(scope.key, "spent", micros).pexpireat(scope.key, scope.keyExpiresAtMs).exec();
    },

    async ping() {
      if (client.status === "wait") await client.connect();
      await client.ping();
    },

    async close() {
      client.disconnect();
    },
  };
}
