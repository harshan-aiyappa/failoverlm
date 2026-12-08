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
             ├──► Budgets + breaker state (Redis)
             └──► Tracing (OpenTelemetry): one trace ID through every hop
```

| Component | Responsibility | Decided in |
|---|---|---|
| API | One request and stream format for every caller | — |
| Request guard | Who is calling, is there budget left, personal-data hook | — |
| Router | Pick the model chain for a task type from config | — |
| Fallback chain | Try in order; timeouts; skip providers with an open circuit | — |
| Mid-stream resume | Continue a broken stream on the next provider | — |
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

**Failure before the first token:** timeout, 429 or 5xx → circuit breaker counts it → next provider
in the chain → the caller sees one answer, the record shows two attempts.

**Failure mid-stream:** the stream stalls or errors after some tokens → the next provider continues
→ the caller's stream keeps going → each attempt is priced once. How to continue cleanly is the
hard problem of this project and gets its own note.

## Not in v1

Response caching, semantic routing by embeddings, multi-region deployment, a hosted dashboard.
