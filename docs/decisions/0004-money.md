# ADR 0004: The cost ledger in Postgres, budgets in Valkey

- **Status:** Ready to accept, pending exercise 4 (11 Dec 2026). Proposed 2026-12-09 and built this
  way in S4; amended at checkpoint 2 (below). The hold scripts are a placeholder until exercise 4
  makes them crash-safe and idempotent; this is accepted when they are in and measured, and Harshan approves.
- **Decides:** where cost and budget state live, how a budget stops spend, and what happens when
  either store is down. The measurements behind it are in
  [`docs/learn/05-budgets-and-the-ledger.md`](../learn/05-budgets-and-the-ledger.md).

## Context

Budgets and the ledger are authoritative: when they're wrong, money is wrong (unlike breaker state,
ADR 0002). Lesson 5 measured check-then-charge at 212% of a cap in a burst, and crashed requests
leaking 21% of a cap through holds that were never settled.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **Reserve before every attempt, settle after it.** The hold is the attempt's worst case: estimated input (+20%) and `max_tokens` of output, at the budget's price. (Amended 11 Dec 2026: the margin was 10%; the estimator runs 17% low on code and 11% low on Kannada.) | The race is in the design, not the database: only a reservation closes it. | A burst admits fewer requests than the budget could pay for (Lesson 5: 31% used when 150 arrive at once). |
| 2 | **Every route has `maxOutputTokens`** (default 1,024); the gateway sends `min(client's max_tokens, route's)` upstream. | A hold is only a bound if the call can't exceed it. | Clients can't ask for more than the route allows. |
| 3 | **Holds have IDs and expire;** settling is idempotent by hold ID (exercise 4, Lua in Valkey). | A crashed request must not leak budget; a retried settle must not count twice. | — |
| 4 | **Ledger first, then settle.** One Postgres row per attempt, upserted by attempt ID; corrections are new rows in `adjustments`. | A crash between the two leaves a hold that expires and an undercount the rebuild fixes. The reverse order can leave money spent with no record, which nothing fixes. | Two writes at the end of every attempt (after the client already has its answer). |
| 5 | **Integer micro-dollars and a `price_id` on every row.** | Floats drift over millions of additions; prices change, history must not. | — |
| 6 | **Shadow cost:** every row also records what its tokens would cost at a configured reference price. Budgets can be set on real cost or on shadow cost. | At ₹0 (free and local models) every real cost is zero; shadow cost makes budgets, the burst test and the cost chart real while spending nothing. | The reference price is a stand-in, chosen in config, and labelled as such. |
| 7 | **Valkey, not Redis**, for the counters. | Same protocol and Lua, under an open-source licence (BSD); the project's rule is open first. | — |
| 8 | **Who pays:** a tenant and a feature on every request, from headers until tenant API keys arrive (S6); a request without them is charged to `default` / `unspecified`. | Every row must be attributable. | Until S6 a caller can claim any tenant; budgets are not a security boundary yet. |
| 9 | **A spent budget is HTTP 402 `budget_exhausted`**, with the reset time, distinct from a provider's 429. A failover that can't be reserved ends the answer as truncated. | Callers can tell "you're out of budget" from "the provider is busy". | — |
| 10 | **If Valkey is unreachable:** each instance may spend a small local allowance per time window (`offlineWindowMs`, an hour by default; logged), then answers 503 `budget_store_unavailable`. (Amended 11 Dec 2026: the allowance came back whenever one reserve reached Valkey, so a flapping Valkey refilled it again and again.) If Postgres is unreachable at the end of an attempt, the row goes to the log as `ledger_write_failed` and the settle still happens. The gateway won't start without both. | Failing closed takes every customer down with Valkey; failing open removes the guarantee. A small allowance bounds both. | Up to one allowance of unbudgeted spend per instance per window while Valkey is down. |

## Consequences

- Counters can be rebuilt from the ledger at any time (`npm run money:rebuild`): the ledger is the
  source of truth, Valkey a fast copy.
- The failover tax is a query: spend on attempts that didn't produce the final answer.
- Tests that need the stores run against `docker compose up` locally and service containers in CI.

## As built (S4, 9 Dec 2026)

Where the build had to choose something the decisions above leave open:

- **No row for an attempt that never answered.** One that fails before its first text (an error
  status, a refused connection) releases its hold and writes no ledger row: a refused call is
  assumed free. It's still in the logs. (Amended 11 Dec 2026: a first-token timeout is the
  exception, below. This also said reconciliation against providers' usage figures (S7) would show
  any drift; nothing in S7 does that, and reconciliation is not in v1.)
- **`outcome` describes the attempt itself:** `ok`, `broken` or `client_closed`, with the finish or
  break reason in `detail`. Whether a broken attempt was continued is whether its request has a later
  row (`attempt_no`). Lesson 5's draft (`ok | failed | failover | truncated`) needed to know the next
  attempt's fate before writing, and the broken attempt has to be settled before the next one
  reserves (below).
- **Settle order.** A broken attempt is recorded and settled *before* the next target reserves, so
  its own worst case can't block its continuation. The last attempt is recorded and settled *after*
  the client has its answer, so the ledger write costs the client nothing. The price: for a few
  milliseconds after an answer ends, it still counts at its worst case, so near the cap a request
  sent the instant the previous one finished can be refused though there is room (seen in the first
  measurement run; [record](../measurements/2026-12-09-money.md)).
- **A target the budget can't cover is skipped,** like an open circuit, and the walk goes on (on
  `budgetBasis: "cost"`, a cheaper target may fit). A chain that ends unanswered with any budget
  refusal in it is a 402, with `Retry-After` until the reset; on the first walk no provider is
  called.
- **A failover the budget can't cover** ends the answer where it broke: everything the client was
  sent stays, then an error chunk with code `budget_exhausted` and no `[DONE]` (a single JSON reply:
  402). The broken attempt's row is written as usual.
- **Who pays:** `x-failoverlm-tenant` and `x-failoverlm-feature`, names in `[a-z0-9_-]`, or
  `default` / `unspecified` without them. A malformed name is 400; a tenant the config doesn't list
  is 403 `unknown_tenant`, so a config that takes requests without headers lists `default`.
- **Rows:** `request_id` is text (a client may send its own `x-request-id`); `budget_day`,
  `budget_basis`, `hold_micros` and `shadow_price_id` are recorded so a counter can be rebuilt and
  a hold checked; `trace_id` stays empty until S7 and `prompt_id` / `prompt_version` until S5.
- **Keys:** `fl:budget:<day>:t:<tenant>` and `fl:budget:<day>:f:<tenant>:<feature>` (a feature
  counter only when that feature has its own cap), expiring two days after their UTC day ends. Holds
  expire at the route's deadline + `holdGraceMs` (30 s).
- **`maxOutputTokens` applies with budgets on or off** (decision 2). The fake provider now stops at
  `max_tokens` with `finish_reason: "length"`, as real providers do, since a hold is only a bound
  if the provider enforces it.
- **Measured** (NUMBERS.md, 9 Dec 2026): $0 over the cap in four bursts (150 and 1,500 requests, at
  once and over 15 s); 0 of 50 requests started after the budget was used up; 0 of 300 requests
  charged twice after a mid-stream failover; 504 of 504 answered requests attributed; the reserve
  round trip 0.17 / 0.20 ms (p50 / p95). Holds left by crashed requests: 32% of the cap with the
  placeholder scripts, before exercise 4.

## Checkpoint 2 (11 Dec 2026)

Decided after the walkthrough of S4 (Stops 10 and 11), and built:

1. **The offline allowance is per time window** (decision 10, amended above). It comes back when
   its window ends, never because Valkey answered once. Walkthrough Stop 10, Valkey down, up for one
   request, down again: 8 answered, then 0.
2. **Thinking counts inside `max_tokens`,** as both APIs document, so the hold (all of `max_tokens`)
   covers it. The fake provider now does the same by default; the overrun is a scenario of its own.
   A provider that lets thinking run past `max_tokens` is charged what it reports at settle, and the
   settle logs `hold_overrun` (hold, charge, output and reasoning tokens). The real Gemini stream
   (ADR 0008) checks what Google does.
3. **Input margin 20%** (decision 1, amended above).
4. **A first-token timeout gets an estimated, input-only row** (`outcome: broken`,
   `detail: first_token_timeout`, `usage_source: estimated`): the provider had the request and may
   bill its input. Other attempts that never answered still write none.
5. **`npm run money:replay -- --log <file>`** writes the rows that only reached the log as
   `ledger_write_failed`, then prints the `money:rebuild` command for each day it touched. Safe to
   run twice: one row per attempt id. Without it, a rebuild after a Postgres outage forgets the
   spend (Stop 11: counter 40 µ$, ledger 24 µ$; after replay and rebuild, 40 and 40).
6. **`reasoning_tokens` is filled** from the provider's count (OpenAI's
   `completion_tokens_details.reasoning_tokens`, Gemini's `thoughtsTokenCount`), and the
   `cached_tokens` column, which nothing ever wrote, is dropped (`drop column if exists`, so
   existing ledgers migrate).
7. **A price id means one set of numbers** (decision 5). The config refuses one id used with two
   sets of numbers; at startup the gateway registers every price id in a `prices` table and won't
   start if one is already stored with other numbers. A changed price needs a new id, so old rows
   keep their meaning.
8. **Reconciliation against providers' bills is not in v1** (the "as built" text above, amended).

Still open before this is accepted: exercise 4.
