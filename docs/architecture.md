# Architecture

> **v1.0.0 as built, with both checkpoints' decisions (updated 22 Dec 2026; the numbers are from the
> release code, fc352b6, unless a line gives another date).** Every part below exists and is tested, and
> has its numbers in [`NUMBERS.md`](../NUMBERS.md), except where a line says otherwise. What it doesn't do
> or wasn't measured on is in [`limitations.md`](limitations.md). The decisions behind
> it are records in [`docs/decisions/`](decisions/) ([where each stands](decisions/README.md)); what
> v1 still needs is in [`COMPLETION_CHECKLIST.md`](../COMPLETION_CHECKLIST.md). The reasoning for
> each part is in [`docs/learn/`](learn/), written before its code.
>
> v1.1 (built on a branch, not released yet) adds three parts without changing this design; where each one
> fits is in "v1.1: where the new parts fit", at the end.

## Components

```text
 caller ──► API ──► Request guard ──► Router ──► Fallback chain ──► Provider adapters ──► providers
             │      (key, rate,       (route →    (order, timeouts,   (one per dialect:
             │       redaction)        chain)      circuit breaker,    OpenAI-compatible for
             │                                     budget per attempt, OpenRouter, Ollama, the
             │                                     mid-stream resume)  fake; Gemini)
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
| API | One request and stream format for every caller: OpenAI chat completions in and out (`POST /v1/chat/completions`), plus `POST /v1/prompts/run` for registered prompts; unknown parameters refused by name | S1 (`src/api/server.ts`, `src/api/chat-request.ts`, `src/stream/sse-encoder.ts`); S5 (`src/api/prompt-request.ts`) |
| Request guard | Who is calling, is there budget left, personal-data hook | S4: budget per attempt in the chain (below). S6: tenant keys, route scope and rate (`src/security/keys.ts`, `src/security/rate-limit.ts`, `src/api/server.ts`); redaction and restoring (`src/security/redact.ts`, in `src/chat-handler.ts`); suspicious-input flags (`src/security/suspicious.ts`); egress rules (`src/security/egress.ts`); ADR 0006 |
| Router | Resolve the route the caller names (the `model` field of a chat, `route` in a prompt run) to its chain of targets in config. There is no automatic choice by cost, speed or quality in v1: the operator sets up a route per kind of task (v1.1 adds tiered routes, below) | S2: routes are ordered chains in config; `localOnly` checked at startup |
| Fallback chain | Try in order; timeouts; skip providers with an open circuit | S2 (`src/chat-handler.ts`, `src/routing/`); ADR 0002 |
| Mid-stream resume | Continue a broken stream on the next provider | S3 (`src/chat-handler.ts`, `src/routing/continuation.ts`, `src/stream/hold-back.ts`, `src/stream/join-cleaner.ts`); ADR 0003 |
| Provider adapters | One dialect per API family: the request it builds and the stream parser it returns. Everything after them works on the same normalised events, so an answer can break on one dialect and continue on another | S1 (`src/providers/openai-compatible.ts`, `src/stream/sse-parser.ts`); S8 (`src/providers/dialect.ts`, `src/providers/gemini.ts`); ADR 0008 |
| Prompt registry | Prompts as versioned files, referenced by ID and version | S5 (`src/prompts/registry.ts`, `prompts/`); ADR 0005 |
| Output checks | Treat empty, cut-off or invalid output as a failure; one repair | S5 (`src/checks/`, `src/prompts/runner.ts`); ADR 0005 |
| Cost ledger | Price every attempt; attribute to tenant, feature (prompt version in S5) | S4 (`src/money/ledger.ts`, `src/money/prices.ts`); ADR 0004 |
| Budgets | Reserve before every attempt, settle after; a cap stops spend | S4 (`src/money/money.ts`, `src/money/budget-store.ts`, `src/money/lua/`); ADR 0004 |
| Telemetry | One trace per request (server span, prompt run, checks, a client span per upstream call, events for skips and breaker changes); the SLI (good, bad, excluded) on the root span and the requests counter; metrics labelled by config values only; the trace ID on ledger rows and the request log line | S7 (`src/telemetry.ts`, threaded through `src/api/server.ts`, `src/prompts/runner.ts`, `src/chat-handler.ts`, `src/money/money.ts`; the SDK in `src/telemetry-sdk.ts`; Grafana stack in `docker-compose.yml`, dashboard in `observability/`); ADR 0007 |

## Request lifecycle

**Happy path:** caller → who pays (tenant, feature) → router picks the chain → the attempt's worst
case is reserved (estimated input + 20%, and all of its `max_tokens`, never more than the route's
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
valid one, 503 if the key store is down; failed keys are limited per client address) → the key's
rate, taken right after the key (429) → the body → the key's routes (403; a 404 names only the
routes the key may use) → the tenant is the key's → personal data in the messages is replaced with
placeholders, including disguised forms (full-width digits, zero-width spaces, digits split by dots
or line breaks, spelled-out and internationalised addresses), in time linear in the text, and user text (a prompt run's
variables) is checked for signs of injection, which are only recorded → every attempt and every
continuation sends the placeholder form; upstream calls never follow redirects → placeholders are
put back only on the way to the client; the output checks see the placeholder form. A gateway
listening beyond loopback refuses to start without keys. Logs carry ids, counts and the key's
prefix, never content.
See ADR 0006 and `docs/learn/07-security.md`.

**Money on every path (S4):** each attempt reserves before it's sent. A target the budget can't
cover is skipped like an open circuit; if nobody is left, the caller gets 402 `budget_exhausted`
with the reset time. An attempt that fails before its first text releases its hold and writes no
row. After a mid-stream break, the broken attempt is recorded and settled *before* the next target
reserves, so its hold can't block its own continuation; if no continuation fits the budget, the
answer ends where it broke, with `budget_exhausted`. A first-token timeout writes an estimated,
input-only row. Valkey unreachable: a small allowance per instance and per hour, then 503
`budget_store_unavailable`. Postgres unreachable: the row goes to the log (`ledger_write_failed`)
and the counters still settle; `npm run money:replay` loads those lines back. A crash between
reserve and settle strands nothing: each hold is stored by id with its expiry, every reserve first
takes out the holds whose expiry has passed, and a settle counts once per hold id, even after its
hold expired (exercise 4: 0% of a cap stuck, from 24%). `npm run money:rebuild` resets the counters
from the ledger and marks what it counted, so a late settle can't count it again. See ADR 0004 and `docs/learn/05-budgets-and-the-ledger.md`.

**Failure before the first token:** timeout, 5xx, a dead connection or an empty answer → the
target's circuit breaker counts it → next target in the chain → the caller sees one answer, the
log shows two attempts. A 429 is our quota, not the target's health: the breaker ignores it and the
whole provider account rests until its Retry-After, or only that model when OpenRouter says the limit
is the model's provider's, so the next model on the same account is still tried. Google puts the wait
in the body instead of the header, and the gateway reads both and keeps the longer. A 400 skips the rest of its dialect, not the
route: a target in another dialect still gets the request. Gemini's bad-key 400 counts as a 401. A
refusal is the answer, unless the route sets `onRefusal: "next"`.

**Failure mid-stream:** the stream errors, ends early, drops its connection, or goes silent past
the token-gap limit after some text → the gateway takes what the caller has seen (it ends on a word
boundary, because on a route that can continue, the unfinished word is held back) → the same chain
walk picks a target that can continue it, prefill-capable ones first → that target gets the answer
so far as the start of its own reply → the join cleaner holds its opening only until it can decide,
then cleans it → the caller gets a `failover` chunk and one unbroken answer → each attempt's usage
is recorded on its own. A prompt run (an answer with an output schema) is never continued: nobody
has seen it, so it restarts on the next target. No failover when the deadline runs out or the caller
leaves. When nobody can continue, the stream ends with an error chunk whose code names the cause, as
a 502 would. See ADR 0003 and `docs/learn/04-mid-stream-failover.md`.

**Telemetry on every path (S7):** a chat or prompt request opens a server span → each call sent
upstream is a client span under it (or under the prompt run's span), ending with its outcome, tokens
and finish reason; a skipped target is an event, not a span → the layer that knows how the request
ended writes its outcome on the object it was handed, and the server counts the request as good,
bad or excluded and ends the root span after the handler finishes, even when the caller has left.
A key whose tenant has no budget is counted bad (`tenant_not_configured`), and so is a caller that
left before any of its answer arrived (`abandoned`); one that left mid-answer is excluded
(`client_closed`). No content in any span; no tenant in any metric label. Without an SDK registered,
all of it is a no-op. See ADR 0007 and `docs/learn/08-observability-and-evaluation.md`.

**The SLO and its alerts (exercise 7):** 99.5% of requests good over 30 days ([`docs/slo.md`](slo.md)).
Five Prometheus recording rules turn `failoverlm_requests_total` into the error ratio over 5 minutes
to 3 days; three multi-window burn-rate alerts page at 14.4× (1 h and 5 min) and 6× (6 h and 30 min)
and open a ticket at 1× (3 days and 6 h), in `observability/alerts/`. promtool tests feed them
synthetic traffic (`test/alerts.test.ts`). The local stack has no Alertmanager: locally the rules are
checked, not delivered.

**Two dialects (S8):** a provider names its dialect in config. The OpenAI-compatible one is a body of
messages and a stream of `choices[0].delta` chunks ending in `[DONE]`. The Gemini one puts system text
in `systemInstruction`, turns as `user` and `model`, the model in the URL and the key in a header; its
stream has no end marker, so a clean end is a mapped finish reason. Both produce the same events (text,
finish, usage, error, and thinking), HTTP statuses mean the same thing for both, and an unknown
finish reason is an error in both. Checked against Google on 14 Dec: the parser reads a real stream
unchanged; usage comes on every event; `maxOutputTokens` bounds the thinking. On the free tier that day the
first bytes came after 31 to 42 s, with no thinking streamed before them, past the 10 s first-token
default, so the example config gives the Gemini provider 60 s and `gemini-free` a 120 s deadline (the
defaults are unchanged). An hour later 60 s wasn't always enough: 52 s direct, and twice past 60 s through
the gateway, where local mistral answered inside the deadline. Free-tier latency moves. See ADR 0008.

## Failure modes at a glance

| What fails | What the gateway does | What the caller sees | Measured |
|---|---|---|---|
| A provider before its first token (5xx, reset, timeout, empty answer, unreachable) | One retry of a transient 5xx, then the next target; the breaker counts it | One answer | 0 of 2,700 failed |
| A provider rate-limits us (429) | The whole provider account rests until its Retry-After (for Gemini, the longer of that and the wait in the body; 30 s if it sends none, at most 10 min), or only the model when OpenRouter passes on the limit of the model's own provider; the breaker ignores it | One answer from a target that isn't resting, or a 429 if all rest, with Retry-After set to when the first rest ends. A 502 after mixed failures carries it too when a rest is known | — |
| A provider mid-stream (error event, early end, reset, stall) | Continue on another target from the last whole word, prefill first | One unbroken answer, plus a `failover` chunk | 0 of 2,400; 0 of 2,400 across dialects |
| A provider keeps failing | Its breaker opens; probes after a cool-down | Nothing: it's skipped. If every circuit is open, a 503 with Retry-After set to when the first one lets a probe through | 0 calls while open |
| A tenant's budget runs out | No attempt starts that the budget can't cover | 402 `budget_exhausted` with the reset time | 0 of 50 started; $0 over |
| A request crashes holding budget | The hold expires after the deadline plus grace; the next reserve takes it out | — | 0% of a cap stuck after crashes (24% before exercise 4) |
| A settle is retried, or arrives after its hold expired | Counted once per hold id; the stored amount is released, never the caller's | — | 17 spec tests |
| Valkey down | A small allowance per instance per hour, then 503 | 503 `budget_store_unavailable` | Tested |
| Postgres down at the end of an attempt | The row goes to the log; the counters still settle | Nothing | Tested |
| A provider reports usage no bill can use (null, text, negative, fractional, missing, past 2^53) | The parser drops it and the gateway estimates, marked as such. If a bad count ever reached settle, the hold's worst case is billed and logged | The answer, with usage marked `estimated` | 6 shapes × 2 dialects, end to end (found 9 Dec: before, "02" reached the client and no ledger row was written) |
| A model's output breaks its prompt's schema or rules | One repair with the exact errors, then an honest 502 | The checked value, or a 502 listing why | 0 of 360 returned invalid (7 repaired; 6 on 14 Dec) |
| A caller tries to steer routes, budgets or prompts through text or request fields | Nothing a model writes can change them; bad fields and headers are refused before any provider call | — | 0 of 30 adversarial cases |
| Personal data in a request, plain or disguised | Replaced with placeholders before any provider sees it; names and street addresses go through | Their own data back in the answer | 0 of 63 forms reach a provider (0 of 34 on the release candidate, before split numbers) |
| A 200,000-character message built to slow the redactor | Every pattern is bounded, so the cost is linear | Nothing | 32.4 ms worst case against a 40 ms target (29 ms on 15 Dec; was 3.9 s for 80,000 letters) |
| The telemetry collector is down | Spans are dropped off the request path; logged | Nothing | — |

## Scaling and limits (budgets, keys and telemetry off)

- **One process, one core.** On the release code (fc352b6, 21 Dec), up to 100 requests in flight, about 445
  streamed requests a second (10-token answers), the gateway adds +6.1 / +17.5 ms to the first token (p50 / p95)
  on a route with a fallback, where the unfinished word is held back, and +1.1 / +14.7 ms on a route with one
  target. 200 in flight couldn't be judged (the harness's own noise was 82 ms, twice the target; 39 to 44 ms on
  14 Dec). [Record](measurements/2026-12-21-release-latency.md). On 9 Dec, before checkpoint 1, it was within target at about
  950 a second, under half a core, reaching one full core near 2,000 a second.
  [Record](measurements/2026-12-09-load.md).
- **Scaling out is more processes behind a load balancer.** What they share is already outside the process:
  budgets and holds in Valkey, the ledger and keys in Postgres, prompts as files. What they don't share is breaker
  state (ADR 0002): each process learns a dead target on its own, up to 10 calls each.
- **Cost follows token chunks, not requests:** every chunk is parsed, held back to a word boundary and
  re-encoded. Long answers lower the ceiling in requests a second.
- **What would break first at 10× real traffic:** CPU per process (more processes), then Valkey round trips per
  attempt (0.2 ms each, one per attempt, measured one at a time), then the ledger's write rate (one row per
  answering attempt; batching it is the change). None of those three was measured under load.

## v1.1: where the new parts fit

Built on `feature/v1.1-web`, measured, not released. Each part reuses the request path above rather than adding
one beside it.

- **Tiered routes** ([ADR 0010](decisions/0010-routing-by-difficulty.md); `src/routing/difficulty/`). A route
  may name a fast and a strong route instead of a chain. Between request checks and the chain walk, the scorer
  (a heuristic in v1.1, no model call) gives the request a score from 0 to 1, and the threshold picks the tier.
  From there it is that route's request: its chain, deadline, budget cap, redaction and checks. The tier, the
  scorer and the score go on the ledger row and the root span; the reply headers name the tier and its route. Authority stays with the key:
  a key that may use the tiered route reaches its tiers only through it, and a caller picks a tier only where
  the route and the key both allow it.
- **Tools over MCP** ([ADR 0011](decisions/0011-tools-over-mcp.md); `src/mcp/`). `POST /mcp` goes through the
  same key check, rate limit, Origin check and body limit as the chat API before the SDK reads any JSON-RPC. `ask`
  and `prompt.<id>` call the same chat and prompt pipelines in process, so failover, holds, redaction, checks and
  ledger rows are the HTTP API's, marked `via: mcp:ask`. `authorizeToolCall` decides each call from the key and
  the config. The stdio bridge is a separate process that forwards to `/mcp` over HTTP and decides nothing.
- **The operator console** ([ADR 0009](decisions/0009-console.md); `web/`). A separate Next.js process that
  reads the gateway's config file, Prometheus and the gateway's API from its own server, never the browser, and
  never Postgres or Valkey. It writes nothing.

## Not in v1 or v1.1

Response caching, multi-region deployment, a hosted dashboard, a learned difficulty scorer (v1.2), tool calls
through the chat API (v1.2). Every known limit of what is built, with its source:
[`limitations.md`](limitations.md).
