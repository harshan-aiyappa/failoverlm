# FailoverLM

**An LLM gateway that survives provider outages, even in the middle of an answer.**

One API in front of several model providers and a local model. It decides which model answers,
what happens when one fails, what each request costs, and who is allowed to spend what.

> **Status: v1 built, both checkpoints decided and every decision record accepted; shipping by 31 January
> 2027.** Every "done" line below is measured. Before it ships: the release checks.
> What's left, line by line with its evidence: [`COMPLETION_CHECKLIST.md`](COMPLETION_CHECKLIST.md). The
> problem, the targets and the decisions were written down first ([`docs/learn/`](docs/learn/)), then
> built in measured slices.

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
| **Routes** | Named chains of models in config; the caller names the route (`model` in a chat), the gateway picks the models. Choosing by difficulty is v1.1 |
| **Fallback chain** | Primary → secondary → local model; if every one fails, an honest error that lists each attempt and when to retry, never a made-up answer |
| **Mid-stream failover** | A stream that dies halfway continues on another provider, without charging twice |
| **Timeouts and circuit breaker** | Separate limits for first token, gaps between tokens and the whole call; stop calling a provider that keeps failing |
| **Budgets** | Per customer and per feature, checked *before* spending, so a cap actually stops spend |
| **Cost record** | Every request priced and attributed: day, customer, feature, model, prompt version |
| **Prompt registry** | Prompts are versioned files, not strings in code; every request records which version ran |
| **Output checks** | Empty, cut-off or schema-invalid answers count as failures; one repair attempt, then fail loudly |
| **Keys and redaction** | A tenant key decides who pays, which routes and how fast; personal data is replaced before any provider sees it; logs never hold content |
| **Tracing and metrics** | One trace per request, a span per provider call, every request counted good, bad or excluded; the trace ID on every cost row (OpenTelemetry, a local Grafana) |

Providers for v1, at ₹0: free models on OpenRouter, local models through Ollama, and Google's Gemini API
(free tier), which speaks its own dialect. A fake provider that fails on command, in either dialect, drives
every reliability test. The Gemini dialect is tested against the fake's reading of Google's reference, and
that reading was checked against Google on the free tier: a real stream reads through the parser unchanged
([ADR 0008](docs/decisions/0008-provider-dialects.md), [record](docs/measurements/2026-12-14-gemini.md)).
**The Gemini free tier is slow to start, and often busy:** on 14 Dec its first bytes came after 31 to 52 s,
twice took longer than 60 s, and some calls were refused with 503 ("high demand"). So the Gemini example
waits 60 s for the first token and gives its route 120 s, which leaves room for local mistral to answer
when Gemini doesn't; the defaults stay 10 s and 60 s. The free tier also allows only 20 requests a day per
model: on 14 Dec it was used up by 10:33 UTC (Google's 429 says `RESOURCE_EXHAUSTED` and names the quota),
and the example route then answered from mistral, as it does whenever Gemini is rate-limited or down. Paid
providers (Claude, OpenAI) plug into the same interface; they get tested later with a small, capped spend.

**v1.1:** routing by task difficulty (fast vs reasoning models), tools over MCP, and a dashboard.

## What "done" means, and what was measured

v1 is done when every line here is measured. All eight are; the details and methods are in
[`NUMBERS.md`](NUMBERS.md), against the fake provider unless it says otherwise.

| Done when | Measured (9–14 Dec 2026) |
|---|---|
| A provider killed **before** the first token: zero failed requests | **0 of 2,700** failed, across 9 ways of failing |
| A provider killed **mid-stream**: the answer completes on another provider, and nobody is charged twice | **0 of 2,400** failed, across 4 ways of breaking; **0 of 2,400** when the break and the continuation are in different dialects; **0 of 300** charged twice |
| A budget cap stops spend: no request starts once a customer's budget is used up | **0 of 50** started after the cap; **$0** over the cap in four bursts of up to 1,500 requests; **0%** of a cap left stuck when 10% of requests crash (24% before crash-safe holds) |
| Cost per request is queryable by day, customer and feature | **504 of 504** answered requests have ledger rows with customer, feature and cost; each row also carries its trace ID |
| At least three task types through one interface | **3** (summarise, extract to JSON, classify), 240 runs on local mistral |
| A prompt with two versions compared side by side | **3 of 3** prompt changes compared ticket by ticket, with exact McNemar tests |
| 100+ recorded requests with full metadata | **150** requests through the real gateway on three local models; **161 of 161** rows complete |
| A cost-versus-quality chart across the models it routes to | Below: three local models, on 40 labelled tickets |

And what the gateway costs in latency (target: p95 ≤ 40 ms), on the final code: **+7.4 / +9.0 ms** at the
first token (p50 / p95) one request at a time on a route with a fallback (+2.1 / +3.7 ms with one target, which
skips the word hold-back), and **+7.2 / +18.3 ms** at 100 requests in flight, about 445 streamed requests a
second through one process ([record](docs/measurements/2026-12-14-latency.md)). Telemetry adds about 0.3 ms.

And when to wake someone: an SLO of 99.5% good requests over 30 days, with three burn-rate alerts that
promtool tests show firing on synthetic outages and staying quiet on a healthy service
([`docs/slo.md`](docs/slo.md)).

![Cost against quality for ticket triage: mistral 32 of 40 right, llama3 31 of 40, deepseek-coder 6.7B 17 of 40, at $0.05–$0.07 per 1,000 runs](docs/measurements/2026-12-09-cost-quality.svg)

All three fields right on 40 synthetic tickets, with 95% intervals; cost at one reference price, so cost
differences are token differences. mistral is in-sample (the prompt was written on it). Numbers on these
three local models only; [the record](docs/measurements/2026-12-09-telemetry.md) has the rest.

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
| S2 | Before the first token: routes, timers, error classes, circuit breaker | Done (PR #3–#5, 8 Dec 2026; Retry-After fix PR #13) |
| S3 | Mid-stream failover | Done (PR #6, 9 Dec 2026); checkpoint 1's eight calls (PR #14) and exercise 3, the join cleaner (PR #15), 10 Dec |
| S4 | Cost ledger and budgets | Done (PR #7, 9 Dec 2026; usage fix PR #12); exercise 4, crash-safe holds in Lua: contract and spec (PR #18), scripts and the rebuild fix (PR #20, 14 Dec) |
| S5 | Prompt registry and output checks | Done (PR #8, 9 Dec 2026); exercise 5, the output-check pipeline (PR #17, 11 Dec) |
| S6 | Security: keys, redaction, adversarial tests | Done (PR #9, 9 Dec 2026); exercise 6, ten more adversarial cases and redaction of disguised forms (PR #19, 14 Dec) |
| S7 | Tracing, metrics, evaluation, the cost-versus-quality chart | Done (PR #10, 9 Dec 2026); exercise 7, the SLO, abandoned requests counted bad and the burn-rate alerts (PR #21, 14 Dec) |
| S8 | Ship: measured README, final architecture, decisions; the second dialect (Gemini); overhead under load | Built (PR #11, 9 Dec 2026); checkpoint 2's 36 calls (PR #16, 11 Dec); first real Gemini calls (PR #23, 14 Dec); release checks to do |

The plan behind these slices: [`docs/learn/09-build-plan.md`](docs/learn/09-build-plan.md). Slices were
built first and closed at two checkpoints, after S3 and after S8; every call made at them is in
[`DECISIONS.md`](DECISIONS.md), and what broke along the way in [`FAILURES.md`](FAILURES.md).

## Development

Needs Node 24 (it runs TypeScript directly, no build step).

```bash
npm install
npm run check              # type check, lint, tests
npm run fake               # the fake provider on http://127.0.0.1:8787/v1, for trying things by hand
npm run gateway            # the gateway on http://127.0.0.1:8080, routes from config/failoverlm.example.json
npm run measure:overhead   # the latency the gateway adds (--self-check: the harness's own noise floor; --concurrency 100: under load; --fallback: a route with a fallback)
npm run measure:failover   # S2's numbers: failed requests when the primary dies before the first token, calls to an open circuit
npm run measure:midstream  # S3's numbers: failed requests when the primary dies mid-stream, time to detect a stall (--cross-dialect: across dialects)
npm run measure:joins      # S3's clean-join rate, with real models through Ollama (local, takes minutes)

docker compose up -d       # Valkey and Postgres for budgets and the ledger (loopback only)
npm run gateway -- --config config/failoverlm.budgets.example.json   # the gateway with budgets on
npm run measure:money      # S4's numbers: bursts against a cap, double charges, attribution, the crash leak
npm run money:rebuild      # reset today's budget counters from the ledger and mark what it counted (--dry-run to look first)

npm run eval:prompts       # S5: prompt versions on the labelled tickets, through the gateway, on local mistral (minutes)
npm run prompts:lock       # release new prompt versions (freezes them by hash; --check to list drafts)

npm run gateway -- --config config/failoverlm.secure.example.json   # S6: budgets, tenant keys, an egress allow list
npm run keys -- create --tenant demo --routes test --rate 60          # a tenant key, shown once (list, revoke <prefix>)

npm run gateway -- --config config/failoverlm.gemini.example.json   # S8: Gemini first (60 s for its first token), local mistral behind it (needs GEMINI_API_KEY)

docker compose --profile observability up -d                          # S7: OpenTelemetry collector, Prometheus, Tempo, Grafana (loopback)
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 npm run gateway    # traces and metrics on; Grafana at http://127.0.0.1:3300
npm run measure:telemetry  # S7's numbers: 120 prompt runs on three local models + failing chats, checked in the ledger, Tempo, Prometheus and the logs
node --test test/alerts.test.ts   # exercise 7: the burn-rate alerts against synthetic traffic, with promtool from Docker (docs/slo.md)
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
and put back in the reply. Disguised forms are caught too (full-width digits, zero-width spaces,
digits split by dots or line breaks, internationalised and spelled-out addresses), in time linear in
the text. Names and street addresses are not caught.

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
| [`docs/handbook/`](docs/handbook/) | A study handbook that walks the code one stop at a time: `npm run handbook` builds it as a PDF and an HTML page (needs Chrome). Demos for each stop are in [`scripts/walkthrough/`](scripts/walkthrough/) |
| [`docs/architecture.md`](docs/architecture.md) | Components, request lifecycle, failure modes, measured limits |
| [`docs/decisions/`](docs/decisions/) | Architecture decision records, and [where each one stands](docs/decisions/README.md) |
| [`docs/measurements/`](docs/measurements/) | Dated records behind the numbers: each run, its method and what it shows |
| [`NUMBERS.md`](NUMBERS.md) | Targets and measured results, dated |
| [`COMPLETION_CHECKLIST.md`](COMPLETION_CHECKLIST.md) | Every v1 requirement, its status and the evidence for it |
| [`DECISIONS.md`](DECISIONS.md) | Every decision in one place: the records, the gates and each checkpoint call |
| [`FAILURES.md`](FAILURES.md) | What failed, how it was found and what fixed it |

## Decisions

| # | Decision | Status |
|---|---|---|
| [0001](docs/decisions/0001-language-and-runtime.md) | Language and runtime: TypeScript, a library plus a thin service | Accepted |
| [0002](docs/decisions/0002-breaker-state-in-process.md) | Breaker state in each process; budgets in Valkey | Accepted |
| [0003](docs/decisions/0003-mid-stream-continuation.md) | Continuing a broken answer on another model | Accepted |
| [0004](docs/decisions/0004-money.md) | The cost ledger in Postgres, budgets in Valkey | Accepted |
| [0005](docs/decisions/0005-prompts-and-checks.md) | Prompts as locked files, output checked before the caller sees it | Accepted |
| [0006](docs/decisions/0006-security.md) | Authority from config and keys, personal data redacted, logs without content | Accepted |
| [0007](docs/decisions/0007-observability.md) | OpenTelemetry by hand, the SLI decided in the gateway, cost per trace | Accepted |
| [0008](docs/decisions/0008-provider-dialects.md) | Provider dialects behind one seam, and Gemini as the second | Accepted |

## Licence

[Apache 2.0](LICENSE).
