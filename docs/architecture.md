# Architecture (draft)

> **Draft.** This is the shape, not the final design. Each part is worked through in `docs/learn/`
> and fixed by a decision record before it's built.

## Components

```text
 caller ──► API ──► Request guard ──► Router ──► Fallback chain ──► Provider adapters ──► providers
             │      (auth, budget     (task →     (order, timeouts,   (one per dialect:
             │       check, PII hook)  model)      circuit breaker,    OpenRouter, Ollama,
             │                                     mid-stream resume)  later Claude/OpenAI/Gemini)
             │
             ├──► Prompt registry (versioned prompt files)
             ├──► Output checks (empty / cut off / schema; one repair attempt)
             ├──► Cost ledger (Postgres): one row per attempt that got an answer
             ├──► Budgets (Valkey): holds and counters; breaker state stays in each process (ADR 0002)
             └──► Telemetry (OpenTelemetry API): one trace per request, a span per upstream call,
                  metrics with bounded labels; the trace ID on every ledger row and log line
```

| Component | Responsibility | Decided in |
|---|---|---|
| API | One request and stream format for every caller | — |
| Request guard | Who is calling, is there budget left, personal-data hook | S4: budget per attempt in the chain (below). S6: tenant keys, route scope and rate (`src/security/keys.ts`, `src/security/rate-limit.ts`, `src/api/server.ts`); redaction and restoring (`src/security/redact.ts`, in `src/chat-handler.ts`); suspicious-input flags (`src/security/suspicious.ts`); egress rules (`src/security/egress.ts`); ADR 0006 |
| Router | Pick the model chain for a task type from config | S2: routes are ordered chains in config; `localOnly` checked at startup |
| Fallback chain | Try in order; timeouts; skip providers with an open circuit | S2 (`src/chat-handler.ts`, `src/routing/`); ADR 0002 |
| Mid-stream resume | Continue a broken stream on the next provider | S3 (`src/chat-handler.ts`, `src/routing/continuation.ts`, `src/stream/hold-back.ts`, `src/stream/join-cleaner.ts`); ADR 0003 |
| Provider adapters | Translate requests, streams, errors and usage per provider | — |
| Prompt registry | Prompts as versioned files, referenced by ID and version | S5 (`src/prompts/registry.ts`, `prompts/`); ADR 0005 |
| Output checks | Treat empty, cut-off or invalid output as a failure; one repair | S5 (`src/checks/`, `src/prompts/runner.ts`); ADR 0005 |
| Cost ledger | Price every attempt; attribute to tenant, feature (prompt version in S5) | S4 (`src/money/ledger.ts`, `src/money/prices.ts`); ADR 0004 |
| Budgets | Reserve before every attempt, settle after; a cap stops spend | S4 (`src/money/money.ts`, `src/money/budget-store.ts`, `src/money/lua/`); ADR 0004 |
| Telemetry | One trace per request (server span, prompt run, checks, a client span per upstream call, events for skips and breaker changes); the SLI (good, bad, excluded) on the root span and the requests counter; metrics labelled by config values only; the trace ID on ledger rows and the request log line | S7 (`src/telemetry.ts`, threaded through `src/api/server.ts`, `src/prompts/runner.ts`, `src/chat-handler.ts`, `src/money/money.ts`; the SDK in `src/telemetry-sdk.ts`; Grafana stack in `docker-compose.yml`, dashboard in `observability/`); ADR 0007 |

## Request lifecycle

**Happy path:** caller → who pays (tenant, feature) → router picks the chain → the attempt's worst
case is reserved (estimated input + 10%, and all of its `max_tokens`, never more than the route's
`maxOutputTokens`) → first provider streams → output checks pass (S5) → the caller has its answer →
the attempt's ledger row is written, then its hold settled at the real cost → response carries
model, tokens and usage. The request's trace ID is on its ledger rows and its log line (S7).

**A prompt run (S5):** caller → `POST /v1/prompts/run` names a prompt (pinned version, a canary
share, or an exact `id@N`), a route and variables → the prompt is rendered (static system text,
then the user template) → it runs down the route's chain exactly like a chat request, not streamed
→ the output checks (finished, empty, cheap fix, schema, rules) → on failure, one repair with the
exact errors → the checked value, or an honest 502. Ledger rows carry the prompt's id and version.
See ADR 0005 and `docs/learn/06-prompts-and-output-checks.md`.

**Security on every path (S6):** the tenant key is checked before the body is read (401 without a
valid one, 503 if the key store is down) → the key's routes and rate (403, 429) → the tenant is the
key's → personal data in the messages is replaced with placeholders, and user text (a prompt run's
variables) is checked for signs of injection, which are only recorded → every attempt and every
continuation sends the placeholder form; upstream calls never follow redirects → placeholders are
put back only on the way to the client. Logs carry ids, counts and the key's prefix, never content.
See ADR 0006 and `docs/learn/07-security.md`.

**Money on every path (S4):** each attempt reserves before it's sent. A target the budget can't
cover is skipped like an open circuit; if nobody is left, the caller gets 402 `budget_exhausted`
with the reset time. An attempt that fails before its first text releases its hold and writes no
row. After a mid-stream break, the broken attempt is recorded and settled *before* the next target
reserves, so its hold can't block its own continuation; if no continuation fits the budget, the
answer ends where it broke, with `budget_exhausted`. Valkey unreachable: a small allowance per
instance, then 503 `budget_store_unavailable`. Postgres unreachable: the row goes to the log and the
counters still settle. See ADR 0004 and `docs/learn/05-budgets-and-the-ledger.md`.

**Failure before the first token:** timeout, 5xx, a dead connection or an empty answer → the
target's circuit breaker counts it → next target in the chain → the caller sees one answer, the
log shows two attempts. A 429 is our quota, not the target's health: the breaker ignores it and the
whole provider account rests until its Retry-After. A 400 stops the chain (every target would
refuse it).

**Failure mid-stream:** the stream errors, ends early, drops its connection, or goes silent past
the token-gap limit after some text → the gateway takes what the caller has seen (it always ends on
a word boundary, because the unfinished word is held back) → the same chain walk picks a target
that can continue it, prefill-capable ones first → that target gets the answer so far as the start
of its own reply → its opening is cleaned at the join → the caller gets a `failover` chunk and one
unbroken answer → each attempt's usage is recorded on its own. No failover when the deadline runs
out or the caller leaves. See ADR 0003 and `docs/learn/04-mid-stream-failover.md`.

**Telemetry on every path (S7):** a chat or prompt request opens a server span → each call sent
upstream is a client span under it (or under the prompt run's span), ending with its outcome, tokens
and finish reason; a skipped target is an event, not a span → the layer that knows how the request
ended writes its outcome on the object it was handed, and the server, when the response closes,
counts the request as good, bad or excluded and ends the root span. No content in any span; no
tenant in any metric label. Without an SDK registered, all of it is a no-op. See ADR 0007 and
`docs/learn/08-observability-and-evaluation.md`.

## Not in v1

Response caching, semantic routing by embeddings, multi-region deployment, a hosted dashboard.
