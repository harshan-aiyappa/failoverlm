/**
 * The cost ledger in Postgres: one row per attempt that got an answer, the
 * source of truth for money (ADR 0004). Budget counters in Valkey are a copy
 * that can be rebuilt from it.
 *
 * - Rows are written once. A retried write of the same attempt changes nothing
 *   (insert … on conflict do nothing); corrections are new `adjustments` rows.
 * - Integer micro-dollars, with the price id each figure was computed from.
 * - Every row says who pays (tenant, feature) and which UTC day's budget it
 *   counted against.
 *
 * An attempt that failed before its first token gets no row: a refused or
 * unanswered call is assumed free. Its hold is released, and the attempt is in
 * the logs. If a provider does bill an unanswered prompt, reconciliation
 * against its usage figures (S7) shows the drift.
 */
import pg from "pg";

export type UsageSource = "exact" | "estimated";
/** What happened to the attempt's own stream. Whether another target continued a broken one is a later row of the same request. */
export type AttemptOutcome = "ok" | "broken" | "client_closed";
export type BudgetBasis = "cost" | "shadow";

export interface AttemptRow {
  attemptId: string;
  requestId: string;
  /** 1 for the first attempt of the request, counting every call sent upstream. */
  attemptNo: number;
  tenant: string;
  feature: string;
  route: string;
  provider: string;
  model: string;
  /** The registered prompt this attempt ran (S5), if it was a prompt run. */
  promptId?: string;
  promptVersion?: number;
  /** The tenant key the request came with (S6), when keys are on. */
  keyId?: string;
  /** Signs that the user's text tried to instruct the model (S6): for review, never a gate. */
  suspicious?: readonly string[];
  /** The request's trace (S7), when tracing is on. */
  traceId?: string;
  inputTokens: number;
  outputTokens: number;
  usageSource: UsageSource;
  priceId: string;
  costMicros: number;
  shadowPriceId: string;
  shadowMicros: number;
  /** Which of the two the budget counted, and in which UTC day. */
  budgetBasis: BudgetBasis;
  budgetDay: string;
  holdMicros: number;
  outcome: AttemptOutcome;
  /** The finish reason when ok, the break reason when broken. */
  detail: string;
  startedAt: Date;
  endedAt: Date;
}

export interface ScopeSpend {
  tenant: string;
  /** Undefined for the tenant's own total. */
  feature?: string;
  micros: number;
}

export interface Ledger {
  /** Creates the tables if they don't exist. Safe to run on every start. */
  migrate(): Promise<void>;
  /** True if this call wrote the row, false if it was already there. */
  record(row: AttemptRow): Promise<boolean>;
  /** Spend per tenant and per tenant × feature in one budget day, on the given basis (for rebuilding counters). */
  spendByScope(day: string, basis: BudgetBasis): Promise<ScopeSpend[]>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const SCHEMA = `
create table if not exists attempts (
  attempt_id       uuid primary key,
  request_id       text not null,
  attempt_no       int not null check (attempt_no >= 1),
  tenant_id        text not null,
  feature          text not null,
  route            text not null,
  provider         text not null,
  model            text not null,
  prompt_id        text,
  prompt_version   int,
  input_tokens     int not null check (input_tokens >= 0),
  output_tokens    int not null check (output_tokens >= 0),
  cached_tokens    int not null default 0,
  reasoning_tokens int not null default 0,
  usage_source     text not null check (usage_source in ('exact', 'estimated')),
  price_id         text not null,
  cost_micros      bigint not null check (cost_micros >= 0),
  shadow_price_id  text not null,
  shadow_micros    bigint not null check (shadow_micros >= 0),
  budget_basis     text not null check (budget_basis in ('cost', 'shadow')),
  budget_day       date not null,
  hold_micros      bigint not null check (hold_micros >= 0),
  outcome          text not null check (outcome in ('ok', 'broken', 'client_closed')),
  detail           text not null,
  started_at       timestamptz not null,
  ended_at         timestamptz not null,
  trace_id         text
);
create index if not exists attempts_request on attempts (request_id);
alter table attempts add column if not exists key_id uuid;
alter table attempts add column if not exists suspicious text[] not null default '{}';
create index if not exists attempts_budget on attempts (budget_day, tenant_id, feature);

create table if not exists adjustments (
  id           bigserial primary key,
  attempt_id   uuid not null references attempts,
  delta_micros bigint not null,
  reason       text not null,
  created_at   timestamptz not null default now()
);
`;

const INSERT = `
insert into attempts (
  attempt_id, request_id, attempt_no, tenant_id, feature, route, provider, model,
  input_tokens, output_tokens, usage_source, price_id, cost_micros, shadow_price_id, shadow_micros,
  budget_basis, budget_day, hold_micros, outcome, detail, started_at, ended_at, prompt_id, prompt_version,
  key_id, suspicious, trace_id
) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
on conflict (attempt_id) do nothing
`;

export interface PostgresLedgerOptions {
  url: string;
  /** Tables go in this schema (created if missing). Tests and measurements use their own. Default "public". */
  schema?: string;
  /** Milliseconds a write may take before it counts as failed. Default 2,000. */
  statementTimeoutMs?: number;
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function createPostgresLedger({ url, schema = "public", statementTimeoutMs = 2_000 }: PostgresLedgerOptions): Ledger {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`schema names: lower-case letters, digits and _ (got "${schema}")`);
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 2_000,
    statement_timeout: statementTimeoutMs,
    options: `-c search_path=${schema}`,
  });
  // An idle client losing its connection is reported here; queries report their own failures.
  pool.on("error", () => {});

  return {
    async migrate() {
      await pool.query(`create schema if not exists ${schema}`);
      await pool.query(SCHEMA);
    },

    async record(row) {
      const result = await pool.query(INSERT, [
        row.attemptId,
        row.requestId,
        row.attemptNo,
        row.tenant,
        row.feature,
        row.route,
        row.provider,
        row.model,
        row.inputTokens,
        row.outputTokens,
        row.usageSource,
        row.priceId,
        row.costMicros,
        row.shadowPriceId,
        row.shadowMicros,
        row.budgetBasis,
        row.budgetDay,
        row.holdMicros,
        row.outcome,
        row.detail,
        row.startedAt,
        row.endedAt,
        row.promptId ?? null,
        row.promptVersion ?? null,
        row.keyId ?? null,
        row.suspicious ?? [],
        row.traceId ?? null,
      ]);
      return result.rowCount === 1;
    },

    async spendByScope(day, basis) {
      // Adjustments correct real cost, so they only count when budgets are on real cost.
      const column = basis === "cost" ? "a.cost_micros + coalesce(adj.delta, 0)" : "a.shadow_micros";
      const result = await pool.query<{ tenant_id: string; feature: string | null; micros: string }>(
        `select a.tenant_id, case when grouping(a.feature) = 1 then null else a.feature end as feature,
                sum(${column})::bigint as micros
           from attempts a
           left join (select attempt_id, sum(delta_micros) as delta from adjustments group by attempt_id) adj using (attempt_id)
          where a.budget_day = $1
          group by grouping sets ((a.tenant_id), (a.tenant_id, a.feature))`,
        [day],
      );
      return result.rows.map((row) => ({ tenant: row.tenant_id, ...(row.feature !== null ? { feature: row.feature } : {}), micros: Number(row.micros) }));
    },

    async ping() {
      await pool.query("select 1");
    },

    async close() {
      await pool.end();
    },
  };
}
