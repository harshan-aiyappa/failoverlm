# 05 · Budgets and the cost ledger

A budget is a promise: *this customer (or feature) will not spend more than X per day*. The cost
ledger is the evidence: every attempt, what it cost, and who it's charged to. Both are
authoritative state: when they're wrong, money is wrong.

## Why the obvious version fails

The obvious version: check what's been spent, call the model, add the cost.

The gap between the check and the charge is **the model call itself**, seconds long, so every
request in flight passes the check before any of them pays. Making the counter atomic doesn't help;
the race is in the design, not in the database.

## Reserve, then settle

Like a fuel pump holding an amount on your card before you fill up:

1. **Reserve** before the call: input cost + `max_tokens` × output price. Atomically:
   `if spent + held + hold ≤ cap then held += hold else deny`.
2. **Call** the model.
3. **Settle** after: `held -= hold; spent += actual`.
4. **Release** the hold if the call fails without cost.

On a failover, reserve B's worst case (prompt + partial + remaining output) **before** calling B
(Lesson 4).

## Measured: the race on a real Redis

My Mac, 8 Dec 2026: a temporary Redis, 150 requests, a $0.10 daily cap. Each request costs $0.0003
of input plus $0.0002–0.0020 of output (worst case $0.0040, p95 $0.0019); a simulated model call
takes 0.5–1.5 s.

| Arrivals | Strategy | Started | Denied | Spent (share of cap) | Over the cap | Stuck in holds |
|---|---|---|---|---|---|---|
| All at once | Check, then charge | 150 | 0 | **212%** | **$0.1125** | — |
| All at once | Reserve worst case | 23 | 127 | 31% | 0 | 0 |
| All at once | Reserve p95 | 45 | 105 | 65% | 0 | 0 |
| Over 15 s | Check, then charge | 85 | 65 | **119%** | $0.0196 | — |
| Over 15 s | Reserve worst case | 69 | 81 | 95% | 0 | 0 |
| Over 15 s | Reserve p95 | 69 | 81 | 98% | 0 | 0 |
| Over 15 s, 10% of processes crash | Reserve worst case | 61 | 89 | 74% | 0 | **$0.0215 (21% of the cap)** |

The atomic reserve took **0.17–0.35 ms** (p50 / p95), a rounding error against the 40 ms overhead target.

What the numbers say:

1. **Check-then-charge overspends in proportion to concurrency:** 2× the cap in a burst.
   Agent fan-out and retry storms are bursts.
2. **Reserving the worst case never overspends but wastes budget in bursts.** It denied 127
   requests while 69% of the budget went unused. Spread out, it reached 95%.
3. **Crashed requests leak budget.** A hold that is never settled stays forever: 21% of the cap was
   gone, and the denials after it were for money nobody spent.

## Strict or full: the trade-off

| Option | Overspend | Budget used in a burst | Complexity |
|---|---|---|---|
| Reserve the worst case | None | Lowest | Lowest |
| Reserve p95 | At most (worst − p95) × requests in flight | Higher | Low |
| Set `max_tokens` per route realistically | None | Higher: the hold scales with it | Config only |
| Incremental holds: reserve p50, extend in chunks while streaming, stop with `truncated: budget` if an extension is denied | None | Highest | Highest |

The `NUMBERS.md` target "overspend ≤ 1 request's max cost" decides the policy. With p95 holds and
45 requests in flight, the worst case is 45 × ($0.0040 − $0.0019) ≈ **$0.095**, more than 20× one
request's max cost of $0.0043. The demo didn't overspend only because no answer came near
`max_tokens`. So p95 holds need a cap on requests in flight, or the target changes. v1 proposal:
worst-case holds plus realistic `max_tokens` per route; incremental holds later.

## Holds must expire

Every hold gets an ID and an expiry (the route's deadline + margin). The reserve script first
clears expired holds, then checks. Settling is **idempotent by hold ID**: settling twice counts
once, and settling after expiry adds the spend without releasing the hold a second time.

**Decided 11 Dec 2026 (exercise 4), measured on Valkey 9.0.3 first:**
- **Layout per scope:** `<key>:exp`, a sorted set of hold ids by expiry, for the sweep; `<key>:amt`,
  a hash of id → amount, for the settle. Only in-flight holds are open, so their ~164 bytes each
  stay small.
- **Settled markers** replace the amount in `<key>:amt` and live as long as the day's counters (two
  days after the day ends): exact for any retry. About 63 bytes per request per scope, measured:
  KBs at FailoverLM's volume, ~60 MB a day at a million requests.
- **The sweep takes every expired hold,** in the reserve script, before the check. A script blocks
  the server (~0.4 µs per call inside it), but expired holds come only from crashes, so the backlog
  stays small (1,000 at once is 1–2 ms).
- **Every key the scripts touch gets the day's expiry,** passed in as an argument: no key without
  one, and no separate round trip to set it.
- **Defaults:** a hold is expired once its expiry has passed (`expiresAt < now`); settle releases
  the stored amount, never the caller's.
- **Why per-field hash expiry (Valkey 9) doesn't do it:** a field Valkey expires by itself takes
  nothing off `held`. An expiry you can't see is an amount you can't release.

**Built 14 Dec 2026 (exercise 4, given):** `src/money/lua/reserve.lua` and `settle.lua`, to the
calls above; the spec (`test/budget-holds.test.ts`) passes 17 of 17. Budget stuck after crashes,
measured the same way as at the top of this note: **24% of a cap with the placeholder, 0% with
the scripts**, in three runs ([record](../measurements/2026-12-14-money-exercise-4.md)). The rebuild
now marks the holds it counts as settled, so a late settle can't count a request twice.

## Where the state lives

- **Postgres ledger = source of truth.** One row per attempt, append-only.
- **Redis = fast counters** (`spent`, `held`, holds with expiry) for the hot path. If Redis is
  lost, rebuild `spent` from today's ledger rows; open holds die with it, and in-flight requests
  settle into the rebuilt counter.
- **Order at the end of an attempt: ledger first, then settle.** A crash in between leaves a held
  amount (which expires) and an under-counted `spent` (which the periodic rebuild from the ledger
  fixes). The reverse order can leave money spent with no ledger row, which nothing fixes.
- **If Redis is down:** decide explicitly. Failing closed takes every customer down with Redis;
  failing open removes the guarantee. v1 proposal: each gateway instance may spend a small local
  allowance while Redis is unreachable (logged, reconciled), then denies.
- **Several scopes at once** (customer per day, customer per month, feature per day): one script
  reserves against all of them or none.
- **Period boundaries:** a request reserved at 23:59:59 settles into the day it was reserved in.
- **When the budget is used up:** HTTP 402 with `budget_exhausted` and the reset time, so callers
  can tell it apart from a provider 429.

## The ledger

```sql
create table attempts (
  attempt_id      uuid primary key,   -- one row per attempt; writes are upserts, so retries don't add rows
  request_id      uuid not null,
  tenant_id       text not null,
  feature         text not null,
  route           text not null,
  provider        text not null,
  model           text not null,
  prompt_id       text,
  prompt_version  int,
  input_tokens    int not null,
  output_tokens   int not null,
  reasoning_tokens int not null default 0,
  usage_source    text not null check (usage_source in ('exact', 'estimated')),
  price_id        text not null,      -- the price-table row used; prices change
  cost_micros     bigint not null,    -- integer micro-dollars, never floats
  shadow_micros   bigint not null,    -- what the same tokens cost on a paid reference model
  outcome         text not null,      -- ok | failed | failover | truncated
  started_at      timestamptz not null,
  ended_at        timestamptz,
  trace_id        text not null
);

-- Corrections are new rows, never edits (estimated → exact, provider refunds)
create table adjustments (
  id           bigserial primary key,
  attempt_id   uuid not null references attempts,
  delta_micros bigint not null,
  reason       text not null,
  created_at   timestamptz not null default now()
);
```

- **Integer micro-dollars:** floats drift when summed millions of times.
- **`price_id` per row:** history is priced at the price paid, not today's. So a changed price needs a
  new id: a `prices` table keeps each id's first numbers and refuses a change (checkpoint 2).
- **Append-only with adjustments:** the audit trail shows what was believed when, and what corrected it.
- **Shadow cost:** at ₹0 (free OpenRouter models, local Ollama) every real cost is zero. Recording
  what the same tokens would cost on a paid reference model lets budgets, the cost chart and the
  buyer's story work for real while spending nothing.
- **Reconciliation:** a daily job compares ledger totals per provider with the provider's own usage
  figures and alerts on drift. Not in FailoverLM v1 (decided at checkpoint 2, ADR 0004).

Questions the ledger has to answer in one query each: cost by day × customer × feature; cost per
*successful* answer (failed attempts included); the failover tax (the share of spend on attempts
that didn't produce the final answer).

## Failure modes

| Failure | Defence |
|---|---|
| Check-then-charge race (212% measured) | Atomic reserve before the call |
| Leaked holds after a crash (21% measured) | Hold IDs with expiry; the reserve script sweeps them |
| Double settle on a retry | Settle idempotent by hold ID |
| Duplicate ledger row | Upsert by attempt ID |
| Rounding drift | Integer micro-dollars |
| Price change mid-month | `price_id` per row, a versioned price table |
| Redis lost | Rebuild counters from the ledger |
| Estimated usage never corrected | Adjustment rows; reconciliation alert |
| Input token estimate off (tokenizers differ) | A margin on the input estimate; the actual figure at settle |

## Questions I should be able to answer

1. Why does check-then-charge overspend even when Redis is fast and every operation is atomic?
2. In the burst, worst-case holds denied 127 requests with 69% of the budget unused. Name two ways
   to admit more without breaking the overspend target.
3. The gateway crashes after the ledger write but before settling. What is wrong in Redis
   afterwards, and what repairs it?
4. Why integer micro-dollars, and why a `price_id` on every row?
5. At ₹0 every cost is zero. How do you still test budgets and draw the cost-versus-quality chart?

## Exercise (mine to write)

Crash-safe holds, in Lua for Redis (`brew` Redis is installed): extend the reserve script with hold
IDs and expiry, and write an idempotent settle. Tests: with 10% of requests crashing, nothing is
stuck in holds once the expiry has passed; settling the same hold twice counts once; a settle after
expiry still adds the spend exactly once.

**Where it lives now (9 Dec 2026):** `src/money/lua/reserve.lua` and `settle.lua`, in Valkey (ADR
0004; `docker compose up -d`). Both are the basic placeholder from this lesson, with the contract
(keys, arguments, return values) in their headers; the gateway already calls them. The spec is
`test/budget-holds.test.ts`: 5 cases marked `todo` until they pass (then set `EXERCISE` to `{}`), 5
that already pass and must keep passing. The before: `npm run measure:money` part 5 leaves 32% of
the cap stuck in holds; the after should be 0.
