# FailoverLM release notes

## v1.1.0 (31 Dec 2026)

Built and measured 22–31 Dec 2026 (PR #43). Three parts, each with its decision record.
Nothing in v1.0.0's behaviour changes unless a config turns a part on.

### What it adds

- **Routing by difficulty** ([ADR 0010](docs/decisions/0010-routing-by-difficulty.md)). A route can name two
  ordinary routes as its fast and strong tiers. Each request is scored from 0 to 1 before the first token, and a
  score at or above the threshold (0.5) goes to strong; failover, budgets and checks then run on that tier's
  chain. The reply says which (`x-failoverlm-tier`, `x-failoverlm-route`), and so does the ledger row. A target can
  set `reasoning` (`none` to `high`), so a thinking model can answer inside a small cap. The scorer is a heuristic
  (length, numbers, step words); the learned one is v1.2's.
- **Tools over MCP** ([ADR 0011](docs/decisions/0011-tools-over-mcp.md)). `POST /mcp` (MCP 2026-07-28) serves
  `list_routes`, `budget_status`, `ask` and one `prompt.<id>` per pinned prompt, and `scripts/mcp-stdio.ts`
  bridges stdio clients to it. They are the HTTP API underneath: the same keys, failover, budget holds, redaction,
  output checks and ledger rows (`via: mcp:ask`). A key can be limited to some tools; tool definitions are locked
  in `tools.lock.json`, checked at startup and in CI.
- **An operator console** ([ADR 0009](docs/decisions/0009-console.md)), in `web/`. Ten pages over what the
  gateway already publishes: its config, its Prometheus metrics and its API. It shows routes (tiered ones as two
  cards), providers, models, spend and failovers, and a playground that streams a message through the gateway and,
  with the local test stack, breaks the next answer on purpose. It never writes, listens on 127.0.0.1 only and has
  no sign-in yet.

### Measured for v1.1

Methods and dates in [`NUMBERS.md`](NUMBERS.md), "Routing by difficulty" and "Tools over MCP".

| What | Result |
|---|---|
| Fast against strong tier on 200 labelled items, through the gateway (local mistral, qwen3:8b) | Fast **111 of 200** right, strong **184 of 200**; strong used 7× the output tokens and 8× the time at p50 |
| The heuristic on 90 held-out items, threshold 0.5 | **83%** of all-strong's right answers with 50% of requests on strong: the 95% target is **not met** |
| A thinking model with thinking off, inside a 150-token cap | **60 of 60** tickets answered |
| The official MCP client (TypeScript SDK v2) calling every tool | **0 errors** over HTTP and through the stdio bridge, once it negotiates 2026-07-28 |
| `ask` against the same HTTP chat, row for row | **81 of 100**: not met; every miss is one reset case that behaves the same over HTTP when run alone |
| A provider breaking under `ask` | **0 of 600** failed; **0** provider calls after a budget cap; **0 of 63** planted forms reached a provider |
| Time `ask` adds at p95 | **1.40 ms** (target 5 ms) |
| Tests | Gateway **785 passed, 0 failed**, 19 to-do (the spec of `authorizeToolCall`); console **186 of 186** unit and component tests and browser tests **127 of 127** in CI (Chromium, desktop and phone) and **122 of 122** on WebKit locally |

### Before you rely on it

- The heuristic misses its quality target, and it sent none of the eval set's 60 support tickets to the strong
  tier: turn a tiered route on for traffic that mixes short questions with multi-step arithmetic, not for
  tickets alone.
- `/mcp` speaks 2026-07-28 only: a client on its default 2025 handshake is refused. No OAuth: a key given to an MCP
  client is a spending grant.
- Tool permissions are checked by the key's tool list, the tools' schemas and the chat path (21 adversarial cases,
  0 got through). `authorizeToolCall`, the one function planned to decide every call, is a placeholder in v1.1.
- After a long answer, a reset before the first token is caught by the first-token limit (10 s by default)
  instead of at once, over HTTP and MCP alike ([`FAILURES.md`](FAILURES.md), open).
- The console's request log, key list and budget balance have no gateway endpoint yet; those pages say so.

All of them: [`docs/limitations.md`](docs/limitations.md).

### Next (v1.2)

The kNN scorer over embeddings of labelled examples, with the heuristic as its fallback; a repair on the strong
tier; tool calls through the chat API; `authorizeToolCall`; the reset after a long answer caught at once.

## v1.0.0 (22 Dec 2026)

**An LLM gateway that survives provider outages, even in the middle of an answer.** The first release: one
API in front of several model providers and a local model, which decides which model answers, what happens
when one fails, what each request costs, and who may spend what.

The code in this release is the code every number below was measured on (fc352b6, 21 Dec 2026). Since then
only the documentation, the version field and the Gemini example's model name have changed; no number below
uses Gemini.

### What's in it

- **One API.** `POST /v1/chat/completions` (a subset of OpenAI's) and `POST /v1/prompts/run` for registered
  prompts. Two provider dialects behind it: OpenAI-compatible (OpenRouter, Ollama) and Google's Gemini API.
- **Routes and fallback.** Named chains of models in config. A target that fails before its first token is
  skipped for the next one; a circuit breaker stops calling one that keeps failing; a 429 rests only what it
  limits.
- **Mid-stream failover.** An answer that breaks part way continues on another model from the last whole
  word, in either dialect, without charging twice. The caller gets one answer and a `failover` chunk saying
  who took over.
- **Budgets and a cost ledger.** With budgets on, every attempt reserves its worst case in Valkey before it's
  sent, so a cap stops spend, and every answered attempt gets a priced row in Postgres, by day, customer,
  feature, model and prompt version. A crash strands no budget.
- **Prompts as files, output checked.** Versioned, locked prompt files; empty, cut-off or invalid output is a
  failure, with one repair attempt, then an honest 502.
- **Keys and redaction.** Tenant keys decide who pays, which routes and how fast. Emails, card, Aadhaar and PAN
  numbers, and Indian or `+`-prefixed phone numbers, are replaced before any provider sees them, and logs
  never hold content.
- **Telemetry.** OpenTelemetry traces and metrics, every request counted good, bad or excluded, an SLO of 99.5% with
  three burn-rate alerts, and a local Grafana.

### Measured on this code

Against the fake provider unless it says otherwise. Methods and dates are in [`NUMBERS.md`](NUMBERS.md); the
run is summarised in [the release summary](docs/measurements/2026-12-21-release-numbers.md).

| What | Result |
|---|---|
| A provider killed before the first token | **0 of 2,700** requests failed |
| A provider killed mid-stream | **0 of 2,400** failed; **0 of 2,400** across dialects; **0 of 300** charged twice |
| A budget cap | **0 of 50** started after the cap; **$0** over it; **0%** of a cap stuck after crashes |
| Cost per request | **Every** answered request has its ledger rows, in three runs |
| Adversarial inputs | **0 of 30** changed a route, a budget or a prompt; **0 of 63** planted personal-data forms reached a provider |
| Latency the gateway adds at the first token, p95 (target 40 ms; budgets, keys and telemetry off) | **+9.9 ms** one request at a time; **+17.5 ms** with 100 in flight |
| Recorded requests through the real gateway (three local models) | **210**, with **221 of 221** ledger rows complete and every trace whole |

All 26 rows in `NUMBERS.md` are met; latency under load is judged up to 100 requests in flight, because at
200 the measuring harness's own noise was over the target. Tests: **653 of 653** pass with Valkey and Postgres required, locally
and in CI ([record](docs/measurements/2026-12-22-release-tests.md)).

### Before you rely on it

v1 has had no production traffic, and production-ready isn't claimed. The main limits:

- Redaction is a safety net: names, street addresses and many other forms go through.
- Breaker state and key rate limits are per process.
- No paid provider has been called, and free tiers are slow or rate-limited at times.
- Claude's own API isn't supported yet; it needs a third dialect.
- Quality numbers come from 60 synthetic tickets on local models: direction, not proof.

All of them, with their sources: [`docs/limitations.md`](docs/limitations.md).

### Getting started

Node 24, Ollama for the local routes, and Docker for budgets and the ledger. The steps, the configs and every command
are in the [README](README.md#development).

### Decisions

Eight decision records, all accepted ([`docs/decisions/`](docs/decisions/README.md)); every call made at the
two build checkpoints is in [`DECISIONS.md`](DECISIONS.md), and what broke on the way in
[`FAILURES.md`](FAILURES.md). The design notes behind each part are in [`docs/learn/`](docs/learn/).

### Next (v1.1)

Routing by task difficulty, tools over MCP, and a hosted dashboard.

## Licence

[Apache 2.0](LICENSE).
