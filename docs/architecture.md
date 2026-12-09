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
             ├──► Cost record (Postgres): one row per request and per attempt
             ├──► Budgets (Redis); breaker state stays in each process (ADR 0002)
             └──► Tracing (OpenTelemetry): one trace ID through every hop
```

| Component | Responsibility | Decided in |
|---|---|---|
| API | One request and stream format for every caller | — |
| Request guard | Who is calling, is there budget left, personal-data hook | — |
| Router | Pick the model chain for a task type from config | S2: routes are ordered chains in config; `localOnly` checked at startup |
| Fallback chain | Try in order; timeouts; skip providers with an open circuit | S2 (`src/chat-handler.ts`, `src/routing/`); ADR 0002 |
| Mid-stream resume | Continue a broken stream on the next provider | S3 (`src/chat-handler.ts`, `src/routing/continuation.ts`, `src/stream/hold-back.ts`, `src/stream/join-cleaner.ts`); ADR 0003 |
| Provider adapters | Translate requests, streams, errors and usage per provider | — |
| Prompt registry | Prompts as versioned files, referenced by ID and version | — |
| Output checks | Treat empty, cut-off or invalid output as a failure | — |
| Cost record | Price every attempt; attribute to customer, feature, prompt version | — |
| Budgets | Reserve before calling, settle after; cap stops spend | — |
| Tracing | Request ID and spans across gateway and provider calls | — |

## Request lifecycle

**Happy path:** caller → guard (budget reserved) → router picks the chain → first provider streams
→ output checks pass → cost settled against the reservation → response carries model, prompt
version, tokens, latency, cost, retry count and trace ID.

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

## Not in v1

Response caching, semantic routing by embeddings, multi-region deployment, a hosted dashboard.
