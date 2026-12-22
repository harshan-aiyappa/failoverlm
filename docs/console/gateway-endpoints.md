# Gateway endpoints for the console (proposal)

**Status: Proposed — not built; the v1.0.0 gateway is unchanged.** This page expands three rows of
[integration-gaps.md](integration-gaps.md): `request-log`, `key-admin` and `budget-balance`. Every endpoint,
parameter, field and error code below is a proposal for the owner to approve or reject. Nothing in `src/`
serves them today.

## Why these three pages are blocked

v1.0.0 serves `GET /health`, `POST /v1/chat/completions` and `POST /v1/prompts/run`, and a 404 for any other
path (`src/api/server.ts:26-28`, `src/api/server.ts:218-225`). The data these pages need is in stores only the
gateway and its scripts open:

| Page | Data | Where v1 keeps it |
|---|---|---|
| Request logs | one row per answered attempt | Postgres, table `attempts` (`src/money/ledger.ts:123-154`) |
| API keys | key records; only a hash of each key | Postgres, table `tenant_keys` (`src/security/keys.ts:179-191`) |
| Budgets | spent and held, per scope and UTC day | Valkey hashes (`src/money/budget-store.ts:1-16`) |

The rule (ADR 0009, decision 1): the console reads the gateway's HTTP API, Prometheus and the config file, and
never connects to Postgres or Valkey (`docs/decisions/0009-console.md:26`). Closing a gap is a gateway change
first, then a console change behind the same contract (`docs/decisions/0009-console.md:40-41`).

## Rules shared by all three (proposed)

### Operator credential

v1 has one kind of credential: a tenant key, sent as `Authorization: Bearer flm_live_…`
(`src/security/keys.ts:136-142`). A key names a tenant, its routes and its rate (`src/security/keys.ts:11-13`);
no key is an operator. Keys can be off (`src/config.ts:164-175`), and then the gateway may listen only on
loopback (`src/config.ts:282-283`). Each endpoint below needs an **operator credential that does not exist
yet** (the `console-login` row of `docs/console/integration-gaps.md`). The minimum it must meet:

1. It is not a tenant key, and **a tenant key is never accepted** on `/v1/admin/*`. The admin path never looks
   a tenant key up, so it can't test whether a key is valid. Anything else gets a 401.
2. Off unless configured: unset, `/v1/admin/*` stays the 404 any unknown path gets today
   (`src/api/server.ts:224-225`). Turning tenant keys off must not open the admin paths.
3. Each credential names its holder (a person, or the console's server) for the audit line; it is stored as a
   hash, as tenant keys are (`src/security/keys.ts:4-7`), and revocable.
4. Sent in a header, never a URL; refused ones count per client address, as refused tenant keys do
   (`src/security/keys.ts:17-23`). The console's server holds it, never the browser (`docs/decisions/0009-console.md:27`).

These endpoints are operator-wide: they see every tenant. A tenant reading its own data with its own key is a
different feature (open decision 4). **Shared stores, per-instance limits:** ledger, keys and counters are
shared by every instance (one Postgres, `scripts/gateway.ts:82`, `scripts/gateway.ts:114`; one Valkey,
`scripts/gateway.ts:81`), so any instance gives the same answer. Per instance: the key cache, so a revoke lands
within `auth.cacheMs` on each (`src/security/keys.ts:14-15`, `src/config.ts:167`), and rate limits
(`src/security/rate-limit.ts:6-8`).

### Errors

The gateway's existing envelope, `{"error": {"message", "type", "param", "code"}}` (`src/api/server.ts:351-361`).

| Status | `type` | `code` | In v1? | When |
|---|---|---|---|---|
| 400 | `invalid_request_error` | null; `param` names the field | yes, as body checks do (`src/api/server.ts:263`) | a bad parameter, window, cursor or create field |
| 401 | `invalid_request_error` | `missing_operator_credential`, `invalid_operator_credential` | **new**, shaped like `missing_api_key` / `invalid_api_key` (`src/security/keys.ts:93`) | no credential, a wrong one, or a tenant key; with `www-authenticate` as now (`src/api/server.ts:235`) |
| 404 | `invalid_request_error` | `not_enabled` | **new** | budgets (no `money` section) or keys (no `auth` section) are off |
| 404 | `invalid_request_error` | `key_not_found` | **new** | revoke of an unknown id or prefix |
| 405 | `invalid_request_error` | null | yes (`src/api/server.ts:219`) | wrong method |
| 429 | `rate_limit_error` | `rate_limited` | yes (`src/api/server.ts:245-246`) | over the admin limit; with `retry-after` |
| 500 | `server_error` | null | yes (`src/api/server.ts:207`) | anything unexpected |
| 503 | `server_error` | `key_store_unavailable` | yes (`src/security/keys.ts:95`) | Postgres unreachable on a key call |
| 503 | `server_error` | `budget_store_unavailable` | yes (`src/chat-handler.ts:879-885`) | Valkey unreachable on a budget read |
| 503 | `server_error` | `ledger_unavailable` | **new** | Postgres unreachable or too slow on a ledger read |

### Rate limits, audit, caching

- **Rate limit (proposed):** a token bucket per operator credential, reusing the per-instance limiter
  (`src/security/rate-limit.ts:20-50`); 60 requests a minute to start.
- **Audit (proposed):** the one log line per request (method, path without query, status:
  `src/api/server.ts:158`, `src/api/server.ts:182-192`) gains the operator's id; create and revoke add
  `key_created` / `key_revoked` lines (operator, key prefix, tenant; never the key or hash). v1 records no actor
  for key changes: no such column (`src/security/keys.ts:179-190`), and the CLI only prints
  (`scripts/keys.ts:67-76`). Log lines stay metadata only (`docs/decisions/0006-security.md:31`).
- **Caching (proposed):** every admin response carries `cache-control: no-store`.

## 1. `request-log`: `GET /v1/admin/attempts`

**What the page needs.** The Request logs page (the `columns` in `web/app/(console)/requests/requests-view.tsx`) shows
per attempt: start time, outcome and detail, request id and attempt number, route, provider and model, tenant
and feature, tokens in and out, cost, and duration (`endedAt − startedAt`). It filters by free-text search,
route and outcome (`requestParams` in `web/lib/request-params.ts`), with offset pages of 10 to 100 rows and a
total count (`requestQuerySchema` in `web/lib/server/envelopes.ts`). Row contract: `attemptRowSchema`
(`web/lib/contracts.ts`).

**Where v1 keeps it.** The ledger table `attempts` (`src/money/ledger.ts:123-153`). Indexes: primary key
`attempt_id` (a random UUID, `src/money/money.ts:129`), `attempts_request (request_id)` (`ledger.ts:151`) and
`attempts_budget (budget_day, tenant_id, feature)` (`ledger.ts:154`). **No index on `started_at`.**
`budget_day` is the UTC date of `started_at`; both come from one instant (`src/money/money.ts:210`,
`money.ts:214`). The table exists only with a `money` section in the config (`scripts/gateway.ts:79-82`).
Not in the ledger:

- **Attempts that failed before their first token:** no row, except a first-token timeout, which gets an
  estimated input-only row (`src/money/ledger.ts:12-15`, `src/chat-handler.ts:389-393`). Those are in the logs
  only, so the page can show answered attempts, not every attempt.
- **Prompt or answer text:** no column holds content (`ledger.ts:123-153`), and the write path says so
  (`src/money/money.ts:220-221`). This proposal adds none.
- How the whole request ended (each row is one attempt; a continuation is a later row, `ledger.ts:27`), time
  to first token, the HTTP status the caller got, and a total for a filter.
- Retention: no statement in `src/` or `scripts/` deletes ledger rows; the table only grows.

### Proposed request

| Parameter | Proposed rule |
|---|---|
| `from` | Required ISO 8601 time, unless `requestId` is given. |
| `to` | Optional, default now; `to − from` at most 7 days. |
| `route`, `outcome`, `tenant`, `feature`, `provider`, `model` | Optional exact matches. `outcome`: `ok`, `broken`, `client_closed` (`ledger.ts:145`). |
| `requestId` | Optional exact match: every attempt of one request, served by `attempts_request`. |
| `limit` | 1 to 200, default 50. |
| `cursor` | Opaque, from the last page's `nextCursor`; valid only with the same filters. |

Order: `started_at` newest first, then `attempt_id` to break ties. **Why a cursor:** rows arrive all the time,
newest first. With an offset, each new row shifts every page, so a reader sees duplicates or misses rows, and
page n reads all rows before it. A cursor (the last row's `started_at` and `attempt_id`) asks for "older than
this": stable, the same cost on every page, and no exact total (a count over the window per call). The
console's `total`, `page`, `pageSize` (`requestPageSchema` in `web/lib/contracts.ts`) would become `nextCursor`.

**No free-text search.** The console's box matches a substring in six columns
(`queryAttempts` in `web/lib/server/fixtures.ts`); no index serves that. Proposed: exact filters only. The route list
(`contracts.ts:210`, built from rows at `fixtures.ts:153`) comes from the config the console already reads.

### Proposed response

| Field | Source column | Notes |
|---|---|---|
| `attemptId`, `requestId`, `attemptNo` | `attempt_id`, `request_id`, `attempt_no` | `request_id` may be chosen by the caller (`src/api/server.ts:113`, `server.ts:151-152`) |
| `tenant`, `feature` | `tenant_id`, `feature` | `feature` is `unspecified` with no header (`server.ts:345`) |
| `route`, `provider`, `model` | `route`, `provider`, `model` | |
| `inputTokens`, `outputTokens` | `input_tokens`, `output_tokens` | |
| `costMicros` | `cost_micros` | As written; `adjustments` (`ledger.ts:165-171`) not applied, and nothing in v1 writes them |
| `outcome`, `detail` | `outcome`, `detail` | `detail`: finish reason when ok, break reason when broken (`ledger.ts:64-65`, `src/chat-handler.ts:713-718`) |
| `startedAt`, `endedAt` | `started_at`, `ended_at` | ISO 8601, UTC |
| `reasoningTokens`, `usageSource` | `reasoning_tokens`, `usage_source` | Added (proposed) |
| `shadowMicros`, `budgetBasis` | `shadow_micros`, `budget_basis` | Added (proposed): what the budget counted |
| `keyId`, `traceId` | `key_id`, `trace_id` | Added (proposed); null when keys or tracing are off |
| `promptId`, `promptVersion` | `prompt_id`, `prompt_version` | Added (proposed); null unless a prompt run |
| `suspicious` | `suspicious` | Added (proposed): flag names only (`src/security/suspicious.ts:11-20`), never text |
| `nextCursor` | — | null on the last page |

Left out on purpose: `price_id`, `shadow_price_id`, `hold_micros`, `budget_day`. Example (synthetic):

```json
{ "rows": [{ "attemptId": "00000000-0000-4000-8000-000000000002", "requestId": "example-request-1", "attemptNo": 2,
    "tenant": "example-tenant", "feature": "unspecified", "route": "example-route", "provider": "example-provider",
    "model": "example-model", "inputTokens": 120, "outputTokens": 340, "costMicros": 0, "outcome": "ok", "detail": "stop",
    "startedAt": "2030-01-01T10:00:01.500Z", "endedAt": "2030-01-01T10:00:03.100Z", "reasoningTokens": 0,
    "usageSource": "exact", "shadowMicros": 222, "budgetBasis": "shadow", "keyId": null, "traceId": null,
    "promptId": null, "promptVersion": null, "suspicious": [] }],
  "nextCursor": "example-opaque-cursor" }
```

### Auth, errors, security and privacy

- Operator credential only; never a tenant key. A 400 for a missing `from`, a window over 7 days, a `limit`
  out of range, or a cursor that doesn't match the filters; `not_enabled` (404) when budgets are off;
  `ledger_unavailable` (503).
- No content: none is stored, and the endpoint must not join to anything that holds text. `requestId` can be
  set by the caller (`src/api/server.ts:113`): caller data, used only as an exact filter.
- Operator-wide, so every tenant's traffic: the reason a tenant key must never work here. Row-level security
  isn't built; ADR 0006 says it becomes worth it when tenants can read their own spend
  (`docs/decisions/0006-security.md:41-43`).
- Filters go in as bound parameters only, as the ledger's own queries do (`src/money/ledger.ts:266-277`).

**Performance.** Row counts are unknown: one row per answered attempt, and nothing deletes rows.
`requestId` is served by `attempts_request` and is fast.

- A time window: no index on `started_at`. A `budget_day` range lets `attempts_budget` narrow the read to the
  window's days, but each page then sorts every matching row of those days: slow on a busy day.
- Proposed fix: an index on `(started_at desc, attempt_id desc)`, so a page reads about `limit` rows (more for
  a rare filter). A gateway schema change (`ledger.ts:151-156` is how v1 adds indexes), open decision 5; on a
  large table, built `concurrently`, since a plain build blocks ledger writes.
- Admin reads would share the ledger's pool (10 connections, 2 s timeout, `ledger.ts:189-202`) with the writes.
  Proposed: a separate small pool, same timeout, failing as `ledger_unavailable`.

## 2. `key-admin`: `/v1/admin/keys`

**What the page needs.** The API keys page lists keys (`KeyTable` in `web/app/(console)/keys/keys-view.tsx`): prefix,
status (active, revoked, expired: `keyStatus` in `web/lib/key-command.ts`), tenant, routes, rate limit, label and age.
For a live key list, a Revoke button on each active row fills the revoke form with the key's prefix (`KeyTable`);
fixture rows have none, since they aren't keys in the store. Row contract:
`keyRowSchema` (`web/lib/contracts.ts`). Making, revoking and listing are shown as `npm run keys`
commands to copy (`KeysView`), as ADR 0009 decision 7 requires (`docs/decisions/0009-console.md:32`).

**Where v1 keeps it.** Postgres `tenant_keys` (`src/security/keys.ts:179-191`): `key_id` uuid primary key,
`prefix` unique, `key_hash` unique, `tenant_id`, `routes` (null for every route), `rate_per_minute`, `label`,
`created_at`, `expires_at`, `revoked_at`; index `tenant_keys_tenant (tenant_id)`. A key is `flm_live_` plus 43
base64url characters; the prefix is `flm_live_` plus the first 8 (`keys.ts:4-9`, `keys.ts:30-32`). The hash is
SHA-256 hex of the whole key (`keys.ts:77-79`), and the store's reads never select it (`keys.ts:194`). The
store already has `create`, `list(tenant?)` and `revoke(idOrPrefix)` (`keys.ts:57-69`, `keys.ts:238-262`), used
by `npm run keys` (`scripts/keys.ts:57-79`). Keys exist only with an `auth` section
(`scripts/gateway.ts:113-128`). Every field of `keyRowSchema` maps to a column. **Not stored in v1:** who made
or revoked a key; when a key was last used.

### Proposed requests

| Method and path | Proposed behaviour |
|---|---|
| `GET /v1/admin/keys` | Lists keys, newest first. Optional `tenant` (exact) and `status` (`active`, `revoked`, `expired`). |
| `POST /v1/admin/keys/{id}/revoke` | Revokes one key; no body. `{id}` is the key's id **or its prefix**. |
| `POST /v1/admin/keys` | Makes a key. **Only if open decision 3 allows it;** recommended: creation stays CLI-only in v1.1. |

`{id}` also takes a prefix: operators see the prefix, it is unique (`keys.ts:181`), the store revokes by either
(`keys.ts:65`, `keys.ts:254-262`), and the console's Revoke button sends it (`KeyTable` in `keys-view.tsx`). Revoke is
idempotent: a second one keeps the first time (`keys.ts:257`) and answers 200, saying the key stops working
within `auth.cacheMs` on every instance (`keys.ts:14-15`, `src/config.ts:167`).

Create body, if allowed: `tenant`, `routes`, `ratePerMinute`, `label`, `expiresAt`, with the console form's
checks (`createKeySchema` in `web/lib/key-command.ts`): tenant `[a-z0-9][a-z0-9_-]{0,62}`, routes in the config, rate 1 to
100,000, label ≤ 80 characters without control characters, expiry after today. Also proposed: refuse a tenant
with no budget when budgets are on, since its every request gets 403 `unknown_tenant`
(`src/api/server.ts:312-316`); v1 only logs `keys_without_budget` at start (`scripts/gateway.ts:129-135`). The
CLI checks less: name, rate ≥ 1, a date that parses (`scripts/keys.ts:61-66`). Paging: none at first; `list`
reads the whole table in `created_at` order (`keys.ts:247-252`). Proposed: a cap of 1,000 rows.

### Proposed response

| Field | Source column | Notes |
|---|---|---|
| `id`, `prefix` | `key_id`, `prefix` | The prefix is safe to show and log (`keys.ts:36`) |
| `tenant` | `tenant_id` | Fixed when the key is made |
| `routes`, `ratePerMinute` | `routes`, `rate_per_minute` | null: every route / no limit. The rate is per instance (`keys.ts:41`) |
| `label` | `label` | |
| `createdAt`, `expiresAt`, `revokedAt` | `created_at`, `expires_at`, `revoked_at` | ISO 8601, UTC |
| `status` | derived | Added (proposed), as `keyStatus` derives it (`web/lib/key-command.ts`) |
| `key` | — | Create only, if allowed: the full key, in that one response |

Never returned: `key_hash`. Example (synthetic):

```json
{ "keys": [{ "id": "00000000-0000-4000-8000-0000000000a1", "prefix": "flm_live_EXAMPLE1", "tenant": "example-tenant",
    "routes": ["example-route"], "ratePerMinute": 60, "label": "example label", "status": "active",
    "createdAt": "2030-01-01T09:00:00.000Z", "expiresAt": null, "revokedAt": null }] }
```

A revoke answers `{"key": {…the record, revokedAt set…}, "effectiveWithinMs": 5000}`. A create, if allowed,
answers 201 with `{"key": "<flm_live_ and 43 characters: shown once>", "record": {…}}`.

### Auth, errors, security and privacy

- Operator credential only; never a tenant key. `not_enabled` (404) with no `auth` section; `key_not_found`
  (404) for an unknown id or prefix (the CLI's "No key", `scripts/keys.ts:75`); a 400 naming a bad create
  field; `key_store_unavailable` (503) when Postgres is down.
- Never return a hash. v1 stores no plaintext key (`keys.ts:4-7`), so none can be returned later.
- **Plaintext at creation (open decision 3).** If HTTP creation is approved, the key is shown exactly once, in
  the 201 response, and passes through the console's server and the operator's browser, which ADR 0009
  decision 7 avoids on purpose (`docs/decisions/0009-console.md:32`). It must be `no-store`, never logged, and
  dropped from page state once shown. Recommended: creation stays CLI-only for v1.1.
- Every create and revoke writes an audit line. A key's tenant can't change (`keys.ts:11-13`); no update endpoint.

**Performance.** `tenant` uses `tenant_keys_tenant` (`keys.ts:191`); the full list sorts on unindexed
`created_at`, fine at thousands of rows; revoke uses the primary key or the unique prefix (`keys.ts:180-181`).

## 3. `budget-balance`: `GET /v1/admin/budgets?day=`

**What the page needs.** The Budgets page shows the config's caps and Prometheus's budget refusals
(`BudgetsView` and `Refusals` in `web/app/(console)/budgets/budgets-view.tsx`), and a gap notice where the
live balance would go (`GapNotice gap="budget-balance"`). It needs, per tenant and per capped feature, for one UTC day:
spent, held and left. No console contract exists for it yet (none in `web/lib/contracts.ts`).

**Where v1 keeps it.** Valkey: one hash per scope and UTC day, fields `spent` and `held`, integer micro-USD
(`src/money/budget-store.ts:1-3`).

| Key (default prefix `fl:`) | Holds | Source |
|---|---|---|
| `fl:budget:{day}:t:{tenant}` | hash: `spent`, `held` | `budget-store.ts:92` |
| `fl:budget:{day}:f:{tenant}:{feature}` | the same, only for a feature with its own cap | `budget-store.ts:93-100` |
| `{key}:exp` | sorted set: hold id → expiry, ms | `src/money/lua/reserve.lua:25-28` |
| `{key}:amt` | hash: hold id → amount, or `s` once settled | `reserve.lua:25-28`, `src/money/lua/settle.lua:37` |

The prefix defaults to `fl:` (`src/money/money.ts:94`, `money.ts:100`); the gateway sets none
(`scripts/gateway.ts:109`). Both fields use the budget basis, real cost or shadow price (`src/config.ts:109`,
`money.ts:223`). Caps: `money.tenants[t].dailyMicros` and `features[f].dailyMicros` (`src/config.ts:111-118`).
Every key expires two days after its day ends (`budget-store.ts:16`, `budget-store.ts:91`).

- **`held` can count dead holds.** Expired holds (route deadline plus `holdGraceMs`, `money.ts:134`) are swept
  only by the next reserve on the same key (`reserve.lua:69-87`, `reserve.lua:98-107`), and reserves use the
  current day's key (`money.ts:119-125`). So a past day's `held` can stay above zero until the key expires.
- **Counters can run short of the ledger:** after a failed settle (`money.ts:155-161`), offline spend
  (`money.ts:141-150`) or lost Valkey data; `npm run money:rebuild` resets `spent` (`src/money/rebuild.ts:48-76`).
- **Not stored in v1:** counters for a feature without its own cap (its spend is only in the ledger,
  `src/money/ledger.ts:266-279`); the cap in force earlier in the day; counters older than two days.

### Proposed request

| Parameter | Proposed rule |
|---|---|
| `day` | Optional, default today (UTC); today or one of the two days before, since older counters are gone. A real date, checked as `money:rebuild` does (`scripts/money-rebuild.ts:36`). |
| `tenant` | Optional exact match. |
| `withLedger` | Optional `1`: adds the ledger's spend per scope, for comparison (open decision 10). |

Scopes come from the config, built as the rebuild builds them (`src/money/rebuild.ts:53-58`,
`budget-store.ts:84-101`); the endpoint never scans Valkey (no `SCAN`, no `KEYS`). It only reads: no sweep, no
write. A cap stays a config change (ADR 0009 decision 5, `docs/decisions/0009-console.md:30`).

### Proposed response

| Field | Source | Notes |
|---|---|---|
| `day`, `basis` | request; config `money.budgetBasis` | `cost` or `shadow` |
| `readAt` | gateway clock | A snapshot, not a transaction across scopes |
| `scopes[].tenant`, `.feature` | config | `feature` null for the tenant's own cap |
| `scopes[].capMicros` | config `dailyMicros` | The current config's cap |
| `scopes[].spentMicros` | field `spent` | 0 when the key doesn't exist (`budget-store.ts:153-156`) |
| `scopes[].heldMicros` | `{key}:amt` amounts for ids in `{key}:exp` not yet expired | Live holds only; the raw `held` field may still count dead ones |
| `scopes[].leftMicros` | derived | `max(0, cap − spent − held)`: the reserve's own test (`reserve.lua:89-96`) |
| `scopes[].ledgerSpentMicros` | `attempts`, summed as `spendByScope` does | Only with `withLedger=1` (`ledger.ts:266-279`) |
| `unknownTenants` | ledger | Only with `withLedger=1`: spend with no config entry (`rebuild.ts:74`) |

```json
{ "day": "2030-01-01", "basis": "shadow", "readAt": "2030-01-01T12:00:00.000Z", "scopes": [
    { "tenant": "example-tenant", "feature": null, "capMicros": 5000000, "spentMicros": 1250000, "heldMicros": 4000, "leftMicros": 3746000 },
    { "tenant": "example-tenant", "feature": "example-feature", "capMicros": 1000000, "spentMicros": 300000, "heldMicros": 0, "leftMicros": 700000 } ] }
```

### Auth, errors, security and privacy

- Operator credential only; never a tenant key. `not_enabled` (404) with no `money` section
  (`scripts/gateway.ts:79`); a 400 for a bad or out-of-range `day`; `budget_store_unavailable` (503) when Valkey
  misses its 250 ms timeout (`budget-store.ts:119-128`); `ledger_unavailable` (503) with `withLedger=1`.
- Amounts and names only; no content. Operator-wide. The integration-gaps row suggests a tenant key could read
  its own tenant (the `budget-balance` row of `docs/console/integration-gaps.md`); this proposal doesn't allow it (open decision 4).

**Performance.** Per scope, pipelined: `HMGET`, `ZRANGEBYSCORE`, and `HMGET` of the live hold ids; scopes are
the config's tenants and capped features, and cost grows with in-flight holds, which are few. The store's one
connection also carries every reserve and settle (`budget-store.ts:122-135`), so polling adds to their latency:
the console refreshes this panel at most every 15 s (proposed). `withLedger` adds one grouped query, served by
`attempts_budget` (`ledger.ts:154`, `ledger.ts:266-277`).

## Open decisions

1. Whether v1.1 adds these endpoints at all, or the console ships with gap notices and they wait for a later
   gateway release. Any of them changes the v1.0.0 gateway.
2. The operator credential (`console-login`): environment tokens or OIDC; one for the console's server or one
   per person (an audit line that names a person needs the second).
3. Key creation: CLI-only (recommended for v1.1), or `POST /v1/admin/keys` returning the key once, which
   changes ADR 0009 decision 7.
4. Tenant self-service: may a tenant key read its own rows or balance, as the `request-log` and `budget-balance` rows of `integration-gaps.md`
   suggest? If so, separate endpoints, with row-level security first (`docs/decisions/0006-security.md:41-43`).
5. The ledger index on `(started_at desc, attempt_id desc)`: a gateway schema change, built concurrently.
6. The request log's free-text search and exact total: drop them (recommended) or pay for them.
7. Limits: a 7-day window, 200-row pages, 60 admin calls a minute per credential, a 15 s budget refresh.
8. Ledger retention: v1 deletes nothing. A period, who deletes, and how it fits `money:rebuild` (`src/money/rebuild.ts:50`).
9. A separate Postgres pool or a replica for admin reads, so they can't starve ledger writes.
10. Budget days older than two: refuse (as proposed) or answer from the ledger; and whether to offer `withLedger`.
11. Whether key creation, by CLI or HTTP, checks routes and budgets against the config.
12. Whether `/v1/admin/*` listens on the tenant port or on a separate loopback-only port.

## What the console does until then

- With `FAILOVERLM_CONSOLE_FIXTURES=1`, the request log and key list serve labelled synthetic rows: source
  `fixture`, ids `fx_`, prefixes `flm_live_fx`, a note on every panel (`requestsEnvelope` and `keysEnvelope` in
  `web/lib/server/envelopes.ts`, the header of `web/lib/server/fixtures.ts`).
- Otherwise they answer `missing_endpoint`, and the page shows a gap notice naming the endpoint it needs
  (`web/lib/server/envelopes.ts`, `GAPS` in `web/lib/gaps.ts`).
- The Budgets page has no fixture: config caps, Prometheus refusals and the `budget-balance` gap notice
  (`web/app/(console)/budgets/budgets-view.tsx`). Its rate-limit panel gives the `npm run keys -- list` command
  rather than pointing at a key list. Keys are made, listed and revoked by copying the `npm run keys` command
  the page builds (`createKeyCommand`, `revokeKeyCommand` and `listKeysCommand` in `web/lib/key-command.ts`).

When an endpoint lands, the console's route handler swaps the fixture for it behind the same envelope
(`docs/decisions/0009-console.md:40-41`), and the request log's contract moves from page numbers to a cursor.
