# FailoverLM

**An LLM gateway that survives provider outages, even in the middle of an answer.**

One API in front of several model providers and a local model. It decides which model answers,
what happens when one fails, what each request costs, and who is allowed to spend what.

> **Status: v1.1.0, released 31 December 2026** (tag `v1.1.0`), on top of v1.0.0 (22 December 2026). Every "done"
> line below is measured on the code it describes. What's in it: [`RELEASE_NOTES.md`](RELEASE_NOTES.md); what it
> doesn't do: [`docs/limitations.md`](docs/limitations.md). The problem, the targets and
> the decisions were written down first ([`docs/learn/`](docs/learn/)), then built in measured slices.
>
> **New in v1.1:** a local operator console, routing by task difficulty, and tools over MCP. What it adds and what
> it measured: [`RELEASE_NOTES.md`](RELEASE_NOTES.md#v110-31-dec-2026).

![The console's playground: the primary model's connection drops mid-sentence, the backup model finishes the sentence, and a timeline shows when](docs/images/failover-playground.png)

*The console's playground on the local test stack, with a fake provider: the first model breaks in the middle of a sentence and the next one carries on.*

## Try it: no API key, no Docker

You need Node 24. This starts the gateway with a fake provider that breaks on command, and the console:

```bash
git clone https://github.com/harshan-aiyappa/failoverlm.git && cd failoverlm
npm ci && cd web && npm ci
npm run stack              # the gateway and the fake provider; leave it running

# in a second terminal, from failoverlm/web:
FAILOVERLM_GATEWAY_URL=http://127.0.0.1:51301 FAILOVERLM_LOCAL_STACK_URL=http://127.0.0.1:51303 \
FAILOVERLM_CONFIG_PATH=.local-stack/gateway.json npm run dev
```

Open http://127.0.0.1:51300/playground, break the next answer, and watch another model finish it.
**The full guide,** with real models and how to run the tests: [`docs/guide.md`](docs/guide.md).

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

**Why it grows:** agents make many model calls per task, so small per-call failure rates compound;
models and prices change often; AI spend is now tracked per customer and per feature; security
reviews want one audited path to every model; and more workloads mix cloud and local models.

## What it does

| Piece | What it's for |
|---|---|
| **One API** | Apps call one chat endpoint; FailoverLM speaks the provider's dialect: OpenAI-style or Gemini |
| **Routes** | Named chains of models in config; the caller names the route (`model` in a chat), the gateway picks the models |
| **Fallback chain** | Primary → secondary → local model; if every one fails, an honest error that lists each attempt and, where it can, when to retry; never a made-up answer |
| **Mid-stream failover** | A stream that dies halfway continues on another provider, without charging twice |
| **Timeouts and circuit breaker** | Separate limits for first token, gaps between tokens and the whole call; stop calling a provider that keeps failing |
| **Budgets** | Per customer and per feature, checked *before* spending, so a cap actually stops spend |
| **Cost record** | With budgets on, every answered request priced and attributed: day, customer, feature, model, prompt version |
| **Prompt registry** | Prompts are versioned files, not strings in code; every prompt run records which version ran |
| **Output checks** | An empty answer counts as a failure, so the next model is tried. On prompt runs, an answer that breaks its schema or rules gets one repair attempt, then fails loudly; a cut-off one fails at once |
| **Keys and redaction** | A tenant key decides who pays, which routes and how fast; emails, card, Aadhaar and PAN numbers and Indian or `+`-prefixed phone numbers are replaced in messages before any provider sees them, unless the route opts out (the limits are below); logs never hold content |
| **Tracing and metrics** | With telemetry on: one trace per chat or prompt request, a span per provider call, each request counted good, bad or excluded, and the trace ID on each cost row whose trace is sampled (all of them by default). OpenTelemetry, with a local Grafana |
| **Routing by difficulty** (v1.1) | A route can name a fast route and a strong one; each request is scored before the first token and sent to one of them. v1.1's scorer is a heuristic (length, numbers, step words): on held-out items it kept 83% of all-strong's quality with half the requests on strong, short of the 95% target |
| **Tools over MCP** (v1.1) | `POST /mcp`, and a stdio bridge, let an agent list its routes, check its budget, and ask or run a prompt through the gateway: same keys, failover, budgets, redaction and ledger as the HTTP API |
| **Operator console** (v1.1) | A local web app over what the gateway already publishes (its config, Prometheus, its API): routes, providers, spend, failovers, and a playground that breaks an answer on purpose so you can watch the failover. Read-only, loopback only, no sign-in yet |

Providers for v1, at ₹0: free models on OpenRouter, local models through Ollama, and Google's Gemini API
(free tier), which speaks its own dialect. A fake provider that fails on command, in either dialect, drives
the reliability tests. The Gemini dialect is tested against the fake's reading of Google's reference, and
that reading was checked against Google on the free tier: a real stream reads through the parser unchanged
([ADR 0008](docs/decisions/0008-provider-dialects.md), [record](docs/measurements/2026-12-14-gemini.md)).

**Gemini's free tier suits a demo at most, not production.** On 14 Dec its first bytes took 31 to 52 s when
it answered, and two more attempts had none after 60 s. Later that day (09:38 to 10:33 UTC) it answered none
of 22 calls: 16 got a 503 ("high demand"), 3 had no first token in time and 3 got a 429
([record](docs/measurements/2026-12-14-fresh-clone.md)). Google put the 429s down to the free tier's quota,
20 requests a day per project and model at the time; it can change, so check yours. On 21 Dec (13:25 to
14:00 UTC) `gemini-flash-latest` answered none of 14 calls (13 got a 503, one had no first token in 110 s),
while `gemini-flash-lite-latest` answered the first call it got, its first text after 39 s
([record](docs/measurements/2026-12-21-fresh-clone.md)), so the example uses the lite model. The gateway retries a
503 once at most, then moves on; it moves on from a 429 at once. So the Gemini example waits 60 s for the first token
and gives its route 120 s, which leaves room for local mistral to answer when Gemini doesn't; the defaults
stay 10 s and 60 s. The paid tier wasn't measured.

**Claude isn't supported yet.** Its own API speaks a third dialect, so it needs an adapter that isn't built
([ADR 0008](docs/decisions/0008-provider-dialects.md) has the seam it would fit). No paid provider has been
called so far, OpenAI's own API included; that comes later, with a small, capped spend.

**v1.1** adds the three rows marked above. The console runs next to the gateway; it isn't
hosted. **Left for v1.2:** a learned scorer (nearest neighbours over embeddings of labelled examples), a repair
on the strong tier, and tool calls through the chat API.

**What it doesn't do, and what wasn't measured:** [`docs/limitations.md`](docs/limitations.md), each line with
its source. Production-ready isn't claimed for any part.

## What "done" means, and what was measured

v1 is done when every line here is measured. All eight are; the details and methods are in
[`NUMBERS.md`](NUMBERS.md), against the fake provider unless it says otherwise. Every number here is from
the code being released, `main` at fc352b6 ([summary](docs/measurements/2026-12-21-release-numbers.md)).

| Done when | Measured (21 Dec 2026) |
|---|---|
| A provider killed **before** the first token: zero failed requests | **0 of 2,700** failed, across 9 ways of failing |
| A provider killed **mid-stream**: the answer completes on another provider, and nobody is charged twice | **0 of 2,400** failed, across 4 ways of breaking; **0 of 2,400** when the break and the continuation are in different dialects; **0 of 300** charged twice, in each of three runs |
| A budget cap stops spend: no request starts once a customer's budget is used up | **0 of 50** started after the cap; **$0** over the cap in four bursts of up to 1,500 requests; **0%** of a cap left stuck when 10% of requests crash, in simulated time (24% before crash-safe holds) |
| Cost per request is queryable by day, customer and feature | **Every** answered request (493, 516 and 518 in three runs) has ledger rows with customer, feature and cost |
| At least three task types through one interface | **3** (summarise, extract to JSON, classify), 360 runs on 60 tickets, on local mistral |
| A prompt with two versions compared side by side | **3 of 3** prompt changes compared ticket by ticket on local mistral, with exact McNemar tests |
| 100+ recorded requests with full metadata | **210** requests through the real gateway: 180 prompt runs on three local models, and 30 chats on a route whose first target breaks mid-stream (10 failed over part way, 20 went to the second target from the start); **221 of 221** ledger rows complete, trace ID included |
| A cost-versus-quality chart across the models it routes to | Below: three local models, on 60 labelled tickets |

And what the gateway costs in latency (target: p95 ≤ 40 ms): **+7.7 / +9.9 ms** at the first token (p50 /
p95) one request at a time on a route with a fallback (+2.3 / +4.1 ms with one target, which skips the word
hold-back). Under load, with 100 requests in flight, about half of them through the gateway, and about 445
streamed requests a second passing through its one process: **+6.1 / +17.5 ms** (+1.1 / +14.7 ms with one
target). That was with budgets, keys and telemetry off
([record](docs/measurements/2026-12-21-release-latency.md)). At 200 in flight the measuring harness's own
noise was larger than the target, so that level isn't judged. Telemetry added about 0.3 ms on 9 Dec, within
the harness's own noise.

And when to wake someone: an SLO of 99.5% good requests over 30 days, with three burn-rate alerts that
promtool tests show firing on synthetic outages and staying quiet on a healthy service
([`docs/slo.md`](docs/slo.md)).

![Cost against quality for ticket triage: llama3 46 of 60 right, mistral 44 of 60, deepseek-coder 6.7B 26 of 60, at $0.05–$0.07 per 1,000 runs](docs/measurements/2026-12-21-cost-quality.svg)

All three fields right on 60 synthetic tickets, with 95% intervals; cost at one reference price, so cost
differences are token differences. mistral has a head start: the prompt was written on it, against 40 of the
60 tickets. Numbers on these three local models only;
[the record](docs/measurements/2026-12-21-telemetry.md) has the rest, and `NUMBERS.md` keeps the
9 Dec figures on 40 tickets.

**v1.1, measured 29–31 Dec 2026,** with two targets not met:

| What | Measured |
|---|---|
| Fast against strong tier, 200 labelled items through the gateway (local mistral, qwen3:8b) | Fast **111 of 200** right, strong **184 of 200**, at 7× the output tokens and 8× the time |
| The heuristic scorer on 90 held-out items | **83%** of all-strong's right answers with half the requests on strong: target 95%, **not met** |
| The official MCP client calling every tool | **0 errors** over HTTP and stdio, once it negotiates 2026-07-28 |
| `ask` against the same HTTP chat, row for row | **81 of 100**: target 100, **not met**; every miss is one reset case that behaves the same over HTTP when run alone ([`FAILURES.md`](FAILURES.md)) |
| A provider breaking under `ask` | **0 of 600** failed; **0** provider calls after a budget cap; **0 of 63** planted forms reached a provider |
| Time `ask` adds at p95 | **1.40 ms** (target 5 ms) |
| The console's tests | Vitest **186 of 186**; Playwright **371 of 371**: Chromium desktop 122 and phone 5 (also in CI), Firefox 122, WebKit 122 |

## Why build this when LiteLLM, Portkey and OpenRouter exist

In production I'd start on one of them: they already put many providers behind one API, with fallbacks.
FailoverLM isn't a replacement. It's where I build one hard part by hand and measure it: **what happens when
a stream dies halfway**, so the answer finishes and nobody is charged twice.
[ADR 0001](docs/decisions/0001-language-and-runtime.md) says why it isn't built on LiteLLM. There is no
feature-by-feature comparison with these tools here.

## Common questions

**Has it run in production?** No. It has no production users, and the reliability numbers come from a fake provider that
fails on command, on one machine. A few real failures on free models failed over the same way
([limitations](docs/limitations.md)).

**How does nobody get charged twice when the model switches?** Each provider call gets its own budget hold and its own
cost row, and a hold is settled once by its id, even if the settle is retried. A rescued answer costs what both models
really used, and each part is counted once ([ADR 0004](docs/decisions/0004-money.md)).

**Can I expose the console?** No. It has no sign-in yet, so it listens on 127.0.0.1 only.

**What isn't finished in v1.1?** The per-call permission function for MCP tools (`authorizeToolCall`) is a placeholder;
the key's tool list and the gateway's own route, budget and version checks still apply. The difficulty scorer missed
its quality target, and says so [above](#what-it-does).

## Prior work this grows from

The Ask AI assistant on my portfolio ([harshan-aiyappa.vercel.app](https://harshan-aiyappa.vercel.app))
already runs a small version of this for one site: a model chain, a shared daily budget, a cut-off
for streams that go quiet, output guards, a public eval page, and telemetry that caught a silent
failure (every answer came back empty while the HTTP status said 200). FailoverLM turns that into
a gateway other apps can use.

## Build status

| Slice | What | Status |
|---|---|---|
| S0 | Skeleton, CI, the fake provider | Done (PR #1, 8 Dec 2026) |
| S1 | One call end to end: streaming API, OpenRouter and Ollama adapters | Done (PR #2, 8 Dec 2026) |
| S2 | Before the first token: routes, timers, error classes, circuit breaker | Done (PR #3 and #4, 8 Dec 2026; PR #5, 9 Dec; Retry-After fix PR #13, 10 Dec) |
| S3 | Mid-stream failover | Done (PR #6, 9 Dec 2026); checkpoint 1's eight calls (PR #14) and the join cleaner (PR #15), 10 Dec |
| S4 | Cost ledger and budgets | Done (PR #7, 9 Dec 2026; usage fix PR #12); crash-safe holds in Lua: contract and spec (PR #18), scripts and the rebuild fix (PR #20, 14 Dec) |
| S5 | Prompt registry and output checks | Done (PR #8, 9 Dec 2026); the output-check pipeline (PR #17, 11 Dec) |
| S6 | Security: keys, redaction, adversarial tests | Done (PR #9, 9 Dec 2026); ten more adversarial cases and redaction of disguised forms (PR #19, 14 Dec) |
| S7 | Tracing, metrics, evaluation, the cost-versus-quality chart | Done (PR #10, 9 Dec 2026); the SLO, abandoned requests counted bad and the burn-rate alerts (PR #21, 14 Dec) |
| S8 | Ship: measured README, final architecture, decisions; the second dialect (Gemini); overhead under load | Built (PR #11, 9 Dec 2026); checkpoint 2's 36 calls (PR #16, 11 Dec); first real Gemini calls (PR #23, 14 Dec); release checks: the fresh clone (PR #36), every number on the release code (PR #37) and the history scan (PR #38), 21 Dec; release notes, limitations and test results, 22 Dec. The tag is left |

**v1.1 (PR #43):**

| Slice | What | Status |
|---|---|---|
| Console | The operator console, `web/` ([ADR 0009](docs/decisions/0009-console.md)) | Built and reviewed, 22–30 Dec 2026; three pages wait for gateway endpoints and say so |
| D0 | Both tiers measured on 200 labelled items, through the gateway | Done, 29 Dec |
| D1 | Tiered routes, the heuristic scorer, `reasoning` on a target ([ADR 0010](docs/decisions/0010-routing-by-difficulty.md)) | Done, 29 Dec; the console reads tiered routes, 30 Dec |
| M1–M3 | `/mcp`: `list_routes`, `budget_status`, `ask`, `prompt.<id>`, tool scope, the lock, the stdio bridge ([ADR 0011](docs/decisions/0011-tools-over-mcp.md)) | Done, 29 Dec; `authorizeToolCall` is a placeholder in v1.1 ([limitations](docs/limitations.md)) |
| M4 | A real client, parity, failover, budget, redaction and overhead through `ask` | Measured, 30 Dec |
| D2, D3 | The kNN scorer, and its measured runs | Moved to v1.2 (30 Dec) |

The v1 slices were built first and closed at two checkpoints, after S3 and after S8; every call made at them is in
[`DECISIONS.md`](DECISIONS.md), and what broke along the way in [`FAILURES.md`](FAILURES.md).

## Development

Needs Node 24 (it runs TypeScript directly, no build step).

**Before the first run,** copy `.env.example` to `.env` (git ignores it; never commit a key). The gateway
checks the key of every route in its config when it starts, and won't start if one is blank. The example,
budgets and secure configs all have a `hosted-free` route on OpenRouter, so as shipped they need
`OPENROUTER_API_KEY`, even if you only call the local routes:

- **With OpenRouter:** make a key at [openrouter.ai/keys](https://openrouter.ai/keys) and put it in `.env`.
  The route's free model was rate-limited every time it was tried (8 to 14 Dec), and the route then falls back
  to local mistral, so have Ollama running too.
- **Local only, no key:** copy the config, delete its `hosted-free` route, and start with your copy:
  `npm run gateway -- --config config/local.json`. Every route left runs on this machine.

The `default` route needs [Ollama](https://ollama.com) running, with `mistral` and `llama3` pulled; the
`test` route needs `npm run fake` in another terminal. `measure:joins` and `measure:telemetry` also use
`deepseek-coder:6.7b`. The budgets and secure configs, and `money:rebuild`, also need
`docker compose up -d`; `.env.example` has their local addresses (Ollama's address is in the config).
`money:rebuild` reads the budgets config, so pass it your copy too if you made one.

```bash
npm install
npm run check              # type check, lint, tests
npm run fake               # the fake provider on http://127.0.0.1:8787/v1, for trying things by hand
npm run gateway            # the gateway on http://127.0.0.1:8080, routes from config/failoverlm.example.json (needs OPENROUTER_API_KEY, or a local-only copy: see above)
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

npm run gateway -- --config config/failoverlm.gemini.example.json   # S8: Gemini first (60 s for its first token), local mistral behind it (needs GEMINI_API_KEY; its only route is gemini-free)

npm run measure:routing    # v1.1: both tiers (mistral, qwen3:8b) on the 200 items of evals/difficulty.jsonl, through Ollama (hours; --resume carries on)
npm run measure:curve      # v1.1: a scorer's routing curve from that table, offline
npm run gateway -- --config config/failoverlm.tiers.example.json   # v1.1: a tiered route, helpdesk, over two local models (mistral, qwen3:8b)
npm run tools:lock         # v1.1: after a reviewed change to an MCP tool's definition, prompts included (-- --check only compares)
npm run measure:mcp        # v1.1: ask against the same HTTP chat (parity), failover, budget, redaction and overhead, on the fake
npm run measure:mcp-interop -- --client-dir <dir>   # v1.1: the official MCP client calls every tool (install @modelcontextprotocol/client in <dir> first)
FAILOVERLM_KEY=flm_live_... node scripts/mcp-stdio.ts   # v1.1: MCP over stdin and stdout, forwarded to the gateway (for clients that launch stdio servers)

docker compose --profile observability up -d                          # S7: OpenTelemetry collector, Prometheus, Tempo, Grafana (loopback)
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 npm run gateway    # traces and metrics on; Grafana at http://127.0.0.1:3300
npm run measure:telemetry  # S7's numbers: 180 prompt runs (60 tickets on three local models) + failing chats, checked in the ledger, Tempo, Prometheus and the logs
node --test test/alerts.test.ts   # the burn-rate alerts against synthetic traffic, with promtool from Docker (docs/slo.md)
```

Without Docker, the tests that need Valkey or Postgres are skipped with a reason; CI runs them
against service containers and fails if a store is missing.

Telemetry is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. With it on, each cost row carries its trace
ID, unless `OTEL_TRACES_SAMPLER_ARG` (default 1: keep every trace) dropped that trace.

**Which clients work.** `POST /v1/chat/completions` takes a subset of OpenAI's chat-completions request:
base URL `http://127.0.0.1:8080/v1`, and a route name (`default`, `hosted-free`, `test`) as the `model`. It
accepts `messages` (`system`, `user` and `assistant` roles, text only), `stream`,
`stream_options.include_usage`, `temperature`, `top_p`, `max_tokens`, `stop` and `seed`. Anything else gets a
400 that names it: `tools`, `response_format`, `n`, `max_completion_tokens`, image parts and so on. There is
no `/v1/models` and no `/v1/responses`. So a client can only work if it sends just those fields. OpenAI's
Node SDK (7.74.1) worked for plain and streamed chats when tried by hand on 15 Dec
([record](docs/measurements/2026-12-15-readme-check.md)); no SDK runs in the tests, and no other was tried.

If another model takes over an answer part way through, the stream carries one
extra chunk with an empty delta and a `failover` field (who took over, from whom, how, and after how
many characters); a single JSON reply lists `failovers`. Clients that don't know the field skip it.

With tenant keys on (`auth` in the config), every request sends `Authorization: Bearer flm_live_…`.
The key decides the tenant, the routes it may use and its rate; `x-failoverlm-tenant` may only
repeat the key's tenant, and `x-failoverlm-feature` labels the spend. With keys off, the tenant
header says who pays (default: `default` / `unspecified`). A spent budget is HTTP 402 with code
`budget_exhausted` and the reset time; a key over its rate is a 429 with `Retry-After`.

If Valkey is unreachable, each gateway process may still spend a small allowance ($0.001 an hour by default),
then answers 503.

`Retry-After` is sent when the gateway knows the time:

- **402:** the budget is used up.
- **429:** a key is over its rate, one address sent too many refused keys, or every target is rate-limited.
- **502 or 503, when no target started an answer:** only if a provider's rest or an open circuit's cool-down is
  known.

It isn't sent on a passed deadline (504), an unreachable budget store (503), a request refused as invalid
(400), or an answer that broke part way and couldn't be continued (502). Once an answer is streaming it's too
late for headers: the error arrives as an event in the stream.

On every route that doesn't say `"personalData": "send"`, some personal data in the messages is replaced with
placeholders (`<EMAIL_1>`) before any provider sees it, and put back in the reply: emails, card, Aadhaar and PAN
numbers, and phone numbers that start with a `+` country code or have an Indian format. Some disguises are caught too
(full-width digits, zero-width spaces, groups split by a line break, wide spaces or mixed separators,
internationalised and spelled-out addresses), in time linear in the text. Anything else gets through, for
example names, street addresses, bank or passport numbers, most other phone formats, a number split by a blank
line or a quoted reply's `>`, a number in a table row, and the `stop` strings
([record](docs/measurements/2026-12-15-redaction-split-numbers.md)). It's a safety net, not a guarantee.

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
decides (or its canary, for the share it sets), and with no pin, the latest released version.

**Routing by difficulty (v1.1).** A route can name two ordinary routes as tiers instead of a chain:
`"helpdesk": { "difficulty": { "tiers": { "fast": "helpdesk-fast", "strong": "helpdesk-strong" } } }`. Each
request is scored from 0 (easy) to 1 (hard) before the first token, and a score at or above `threshold`
(default 0.5) goes to the strong tier; failover, money and checks then run on that tier's chain. The reply says
which in `x-failoverlm-tier` and `x-failoverlm-route`. A key that may use `helpdesk` reaches its tiers only
through it. Callers can't pick the tier unless the route sets `"override": true` and their key was made with
`--choose-tier`. A target can also set `"reasoning": "none"` (or `low`, `medium`, `high`), sent as
`reasoning_effort`, so a thinking model doesn't spend a small output cap on thinking
([ADR 0010](docs/decisions/0010-routing-by-difficulty.md)).

**Tools over MCP (v1.1).** With an `"mcp": {}` block in the config, `POST /mcp` serves MCP clients
that speak the 2026-07-28 revision; 2025-era clients are refused with a reply naming it. The tools:
`list_routes` (the routes your key may use), `budget_status` (what your tenant has left today), `ask` (a chat
through one of your routes, answered whole, with the model, attempts, failovers, tokens and cost) and one
`prompt.<id>` per pinned prompt (its variables in, its checked output out, under the prompt's own schema). They
are the HTTP API underneath: the same failover, budget holds, redaction, output checks and ledger rows, marked
`via: mcp:ask` or `via: mcp:prompt.<id>`; a reply that fails its checks is an error, never unchecked output. A
client signs in with a tenant key as its bearer token, checked exactly as on the chat API, so **a key given to an
MCP client is a spending grant**; there is no OAuth sign-in. A key made with `--tools list_routes` sees only that
tool. Browsers may call only from `mcp.allowedOrigins`, and MCP beyond loopback needs keys. Tool definitions are
locked in `tools.lock.json`, which the gateway checks at startup
([ADR 0011](docs/decisions/0011-tools-over-mcp.md)).

Clients that launch local servers over stdio use the bridge, which forwards to a running gateway with a key from
its environment (the gateway still decides everything). In the client's MCP server settings:

```json
{
  "command": "node",
  "args": ["/path/to/failoverlm/scripts/mcp-stdio.ts"],
  "env": { "FAILOVERLM_GATEWAY_URL": "http://127.0.0.1:8080", "FAILOVERLM_KEY": "flm_live_..." }
}
```

Launch it with `node`, as above: plain `npm run` prints a banner on stdout, which the client would read as MCP.

**Clients have to negotiate.** The official TypeScript client (`@modelcontextprotocol/client` 2.6.0) opens with the
2025 handshake unless it's told otherwise, and `/mcp` refuses that. Set `versionNegotiation: { mode: "auto" }` (or pin
2026-07-28) and it lists and calls every tool, over HTTP and through the bridge
([record](docs/measurements/2026-12-30-mcp-interop.md)). Other clients weren't tried.

**The operator console (v1.1).** A Next.js app in [`web/`](web/) that reads one gateway's config, its Prometheus
metrics and its API, and never its database. It runs on 127.0.0.1 only and has no sign-in yet. To try it with
nothing real behind it: `cd web && npm ci && npm run stack` starts the gateway with a fake provider, then
[`web/README.md`](web/README.md) has the one command that starts the console on http://127.0.0.1:51300.

## Repo map

| Path | What |
|---|---|
| [`src/`](src/) | The gateway; `src/testing/` holds the fake provider; `src/mcp/` the MCP endpoint (v1.1) |
| [`web/`](web/) | The operator console (v1.1): Next.js, its own tests and browser tests |
| [`test/`](test/) | Tests, run with Node's built-in test runner |
| [`prompts/`](prompts/) | Registered prompts, one YAML file per version, frozen once released (`prompts.lock.json`) |
| [`evals/`](evals/) | Labelled test sets that prompt versions and models are compared on |
| [`observability/`](observability/) | The Grafana dashboard, provisioned into the local stack |
| [`docs/guide.md`](docs/guide.md) | How to try it, use it with real models, and run the tests |
| [`docs/learn/`](docs/learn/) | Design notes, one per topic, written before the code they explain |
| [`docs/console/`](docs/console/) | What the console can't show yet, and the gateway endpoints it would need |
| [`scripts/walkthrough/`](scripts/walkthrough/) | Small demos of each stage a request goes through |
| [`docs/architecture.md`](docs/architecture.md) | Components, request lifecycle, failure modes, measured limits |
| [`docs/decisions/`](docs/decisions/) | Architecture decision records, and [where each one stands](docs/decisions/README.md) |
| [`docs/measurements/`](docs/measurements/) | Dated records behind the numbers: each run, its method and what it shows |
| [`NUMBERS.md`](NUMBERS.md) | Targets and measured results, dated |
| [`RELEASE_NOTES.md`](RELEASE_NOTES.md) | What each release holds and what it measured |
| [`docs/limitations.md`](docs/limitations.md) | What it doesn't do, doesn't promise, or wasn't measured on |
| [`DECISIONS.md`](DECISIONS.md) | Every decision in one place: the records and each checkpoint call |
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
| [0009](docs/decisions/0009-console.md) | A read-only console over what the gateway already publishes (v1.1) | Accepted |
| [0010](docs/decisions/0010-routing-by-difficulty.md) | Routing by difficulty: two tiers, a scorer before the first token (v1.1) | Proposed; decisions made, kNN moved to v1.2 |
| [0011](docs/decisions/0011-tools-over-mcp.md) | Tools over MCP, as thin views over the gateway (v1.1) | Approved; Accepted once fully measured |

## Contributing

New here? Start with the [good first issues](https://github.com/harshan-aiyappa/failoverlm/labels/good%20first%20issue).
[`CONTRIBUTING.md`](CONTRIBUTING.md) has the setup and the checks. Report a security problem privately:
[`SECURITY.md`](SECURITY.md).

## Licence

[Apache 2.0](LICENSE).
