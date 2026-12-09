# FailoverLM

**An LLM gateway that survives provider outages, even in the middle of an answer.**

One API in front of several model providers and a local model. It decides which model answers,
what happens when one fails, what each request costs, and who is allowed to spend what.

> **Status: building (December 2026).** The problem, the targets and the decisions were written
> down first ([`docs/learn/`](docs/learn/)); now it's built in small measured slices. Progress is
> logged in [`NUMBERS.md`](NUMBERS.md), [`docs/decisions/`](docs/decisions/) and the build status below.

---

## The problem

Teams now call three or four model providers directly from their apps. That breaks in ways a
normal API doesn't:

- **Providers fail partially.** Rate limits (429), overloaded and 5xx errors, a first token that
  takes 20 seconds, a stream that goes silent halfway, and HTTP 200 with an empty answer.
- **Bills surprise people.** A prompt change doubles input tokens; reasoning models spend hidden
  tokens you still pay for; nobody can say which customer or feature spent the money.
- **Models get retired** on short notice, and new versions answer differently.
- **Every provider speaks a different dialect:** request shape, stream format, tool calls, finish
  reasons, error codes.
- **Nobody enforces the rules.** Keys sit in every app, no budget stops spend, no audit trail.

**The case this repo works from:** a SaaS helpdesk startup calls OpenAI and Gemini directly. One
provider outage takes its AI features down for an afternoon. A prompt change quietly doubles the
bill. A model it depends on is announced for retirement. It needs one place where model calls are
routed, failed over, priced and capped.

**Why it grows:** agents make 10–30 model calls per task, so small per-call failure rates compound;
models and prices change monthly; AI spend is now tracked per customer and per feature; security
reviews want one audited path to every model; and more workloads mix cloud and local models.

## What it does (v1 scope)

| Piece | What it's for |
|---|---|
| **One API** | Apps call one endpoint; FailoverLM speaks each provider's dialect |
| **Router** | Config-driven rules: task type → model, by cost, speed and quality |
| **Fallback chain** | Primary → secondary → local model → a degraded but honest answer |
| **Mid-stream failover** | A stream that dies halfway continues on another provider, without charging twice |
| **Timeouts and circuit breaker** | Separate limits for first token, gaps between tokens and the whole call; stop calling a provider that keeps failing |
| **Budgets** | Per customer and per feature, checked *before* spending, so a cap actually stops spend |
| **Cost record** | Every request priced and attributed: day, customer, feature, model, prompt version |
| **Prompt registry** | Prompts are versioned files, not strings in code; every request records which version ran |
| **Output checks** | Empty, cut-off or schema-invalid answers count as failures; one repair attempt, then fail loudly |
| **Keys and redaction** | A tenant key decides who pays, which routes and how fast; personal data is replaced before any provider sees it; logs never hold content |
| **Tracing and metrics** | One trace per request, a span per provider call, every request counted good, bad or excluded; the trace ID on every cost row (OpenTelemetry, a local Grafana) |

Providers for v1: free models on OpenRouter, a local model through Ollama, and one more free hosted
API with its own dialect, so it runs at ₹0. A fake provider that fails on command drives every
reliability test. Paid providers (Claude, OpenAI, Gemini) plug into the same interface; they get tested later with a small, capped spend.

**v1.1:** routing by task difficulty (fast vs reasoning models), tools over MCP, and a dashboard.

## What "done" means

v1 is done when every line here is measured in [`NUMBERS.md`](NUMBERS.md):

- A provider killed **before** the first token: zero failed requests.
- A provider killed **mid-stream**: the answer completes on another provider, and nobody is charged twice.
- A budget cap stops spend: no request starts once a customer's budget is used up.
- Cost per request is queryable by day, customer and feature.
- At least three task types (for example summarise, extract to JSON, classify) through one interface.
- A prompt with two versions whose behaviour can be compared side by side.
- 100+ recorded requests with full metadata, kept as seed data for evaluation.
- A cost-versus-quality chart across the models it routes to.

## Why build this when LiteLLM, Portkey and OpenRouter exist

In production I'd start on one of them. They already give one API across providers, retries,
fallback lists and budgets. FailoverLM is the part I'd add on top, and the part that's hardest to
see in their docs: **what happens when a stream dies halfway**, with exactly-once cost accounting
and measurements to prove it. Before the first code, [`docs/decisions/`](docs/decisions/) records
what each existing tool actually does, checked against its own documentation.

## Prior work this grows from

The Ask AI assistant on my portfolio ([harshan-aiyappa.vercel.app](https://harshan-aiyappa.vercel.app))
already runs a small version of this for one site: a model chain, a shared daily budget, a cut-off
for streams that go quiet, output guards, a public eval page, and telemetry that caught a silent
failure (every answer came back empty while the HTTP status said 200). FailoverLM turns that into
a gateway any app can use.

## Build status

| Slice | What | Status |
|---|---|---|
| S0 | Skeleton, CI, the fake provider | Done (PR #1, 8 Dec 2026) |
| S1 | One call end to end: streaming API, OpenRouter and Ollama adapters | Done (PR #2, 8 Dec 2026) |
| S2 | Before the first token: routes, timers, error classes, circuit breaker | Built (PR #3–#5, 9 Dec 2026); closes at checkpoint 1 |
| S3 | Mid-stream failover | Built except exercise 3 (the join cleaner); closes at checkpoint 1 |
| S4 | Cost ledger and budgets | Built except exercise 4 (crash-safe holds in Lua); closes at checkpoint 2 |
| S5 | Prompt registry and output checks | Built except exercise 5 (the output-check pipeline); closes at checkpoint 2 |
| S6 | Security: keys, redaction, adversarial tests | Built except exercise 6 (the first 10 adversarial cases); closes at checkpoint 2 |
| S7 | Tracing, metrics, evaluation, the cost-versus-quality chart | Built except exercise 7 (`docs/slo.md`); closes at checkpoint 2 |
| S8 | Ship: measured README, final architecture, decisions | — |

The plan behind these slices: [`docs/learn/09-build-plan.md`](docs/learn/09-build-plan.md). Slices are
built first and closed at two learning checkpoints, after S3 and after S8.

## Development

Needs Node 24 (it runs TypeScript directly, no build step).

```bash
npm install
npm run check              # type check, lint, tests
npm run fake               # the fake provider on http://127.0.0.1:8787/v1, for trying things by hand
npm run gateway            # the gateway on http://127.0.0.1:8080, routes from config/failoverlm.example.json
npm run measure:overhead   # the latency the gateway adds (--self-check: the harness's own noise floor)
npm run measure:failover   # S2's numbers: failed requests when the primary dies before the first token, calls to an open circuit
npm run measure:midstream  # S3's numbers: failed requests when the primary dies mid-stream, time to detect a stall
npm run measure:joins      # S3's clean-join rate, with real models through Ollama (local, takes minutes)

docker compose up -d       # Valkey and Postgres for budgets and the ledger (loopback only)
npm run gateway -- --config config/failoverlm.budgets.example.json   # the gateway with budgets on
npm run measure:money      # S4's numbers: bursts against a cap, double charges, attribution, the crash leak
npm run money:rebuild      # reset today's budget counters from the ledger (--dry-run to look first)

npm run eval:prompts       # S5: prompt versions on the labelled tickets, through the gateway, on local mistral (minutes)
npm run prompts:lock       # release new prompt versions (freezes them by hash; --check to list drafts)

npm run gateway -- --config config/failoverlm.secure.example.json   # S6: budgets, tenant keys, an egress allow list
npm run keys -- create --tenant demo --routes test --rate 60          # a tenant key, shown once (list, revoke <prefix>)

docker compose --profile observability up -d                          # S7: OpenTelemetry collector, Prometheus, Tempo, Grafana (loopback)
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 npm run gateway    # traces and metrics on; Grafana at http://127.0.0.1:3300
npm run measure:telemetry  # S7's numbers: 120 prompt runs on three local models + failing chats, checked in the ledger, Tempo, Prometheus and the logs
```

Without Docker, the tests that need Valkey or Postgres are skipped with a reason; CI runs them
against service containers and fails if a store is missing.

Copy `.env.example` to `.env` for provider keys. Any OpenAI client works against the gateway by
changing its base URL to `http://127.0.0.1:8080/v1` and using a route name (`default`, `hosted-free`,
`test`) as the model. If another model takes over an answer part way through, the stream carries one
extra chunk with an empty delta and a `failover` field (who took over, from whom, how, and after how
many characters); a single JSON reply lists `failovers`. Clients that don't know the field skip it.

With tenant keys on (`auth` in the config), every request sends `Authorization: Bearer flm_live_…`.
The key decides the tenant, the routes it may use and its rate; `x-failoverlm-tenant` may only
repeat the key's tenant, and `x-failoverlm-feature` labels the spend. With keys off, the tenant
header says who pays (default: `default` / `unspecified`). A spent budget is HTTP 402 with code
`budget_exhausted` and the reset time; a key over its rate is a 429 with `Retry-After`.

On every route that doesn't say `"personalData": "send"`, emails, phone numbers, and card, Aadhaar
and PAN numbers are replaced with placeholders (`<EMAIL_1>`) before any provider sees the request,
and put back in the reply. Names and street addresses are not caught.

Registered prompts (in `prompts/`, one file per version) run through `POST /v1/prompts/run`, for
summarising, extracting to JSON and classifying alike:

```bash
curl -s http://127.0.0.1:8080/v1/prompts/run -H 'content-type: application/json' -d '{
  "prompt": "ticket-triage", "route": "default",
  "variables": { "ticket_text": "I was charged twice for March. Please refund the duplicate." } }'
```

The reply's `output` is the checked value (parsed JSON, or text); `checks` says whether a cheap fix
or the one repair was needed. Output that still fails its checks is a 502 that lists why, never a
200. `"prompt": "ticket-triage@2"` runs exactly version 2; without a version, the config's pin
decides.

## Repo map

| Path | What |
|---|---|
| [`src/`](src/) | The gateway; `src/testing/` holds the fake provider |
| [`test/`](test/) | Tests, run with Node's built-in test runner |
| [`prompts/`](prompts/) | Registered prompts, one YAML file per version, frozen once released (`prompts.lock.json`) |
| [`evals/`](evals/) | Labelled test sets that prompt versions and models are compared on |
| [`observability/`](observability/) | The Grafana dashboard, provisioned into the local stack |
| [`docs/learn/`](docs/learn/) | Design notes, one per topic, written before the code they explain |
| [`docs/architecture.md`](docs/architecture.md) | Components and request lifecycle (draft) |
| [`docs/decisions/`](docs/decisions/) | Architecture decision records |
| [`NUMBERS.md`](NUMBERS.md) | Targets and measured results, dated |

## Decisions

| # | Decision | Status |
|---|---|---|
| [0001](docs/decisions/0001-language-and-runtime.md) | Language and runtime: TypeScript, a library plus a thin service | Accepted |
| [0002](docs/decisions/0002-breaker-state-in-process.md) | Breaker state in each process; budgets in Redis | Proposed |
| [0003](docs/decisions/0003-mid-stream-continuation.md) | Continuing a broken answer on another model | Proposed |
| [0004](docs/decisions/0004-money.md) | The cost ledger in Postgres, budgets in Valkey | Proposed |
| [0005](docs/decisions/0005-prompts-and-checks.md) | Prompts as locked files, output checked before the caller sees it | Proposed |
| [0006](docs/decisions/0006-security.md) | Authority from config and keys, personal data redacted, logs without content | Proposed |
| [0007](docs/decisions/0007-observability.md) | OpenTelemetry by hand, the SLI decided in the gateway, cost per trace | Proposed |

## Licence

[Apache 2.0](LICENSE).
