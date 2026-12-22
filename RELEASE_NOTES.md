# FailoverLM v1.0.0

**An LLM gateway that survives provider outages, even in the middle of an answer.** The first release: one
API in front of several model providers and a local model, which decides which model answers, what happens
when one fails, what each request costs, and who may spend what.

The code in this release is the code every number below was measured on (fc352b6, 21 Dec 2026). Since then
only the documentation, the version field and the Gemini example's model name have changed; no number below
uses Gemini.

## What's in it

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

## Measured on this code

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

## Before you rely on it

v1 has had no production traffic, and production-ready isn't claimed. The main limits:

- Redaction is a safety net: names, street addresses and many other forms go through.
- Breaker state and key rate limits are per process.
- No paid provider has been called, and free tiers are slow or rate-limited at times.
- Claude's own API isn't supported yet; it needs a third dialect.
- Quality numbers come from 60 synthetic tickets on local models: direction, not proof.

All of them, with their sources: [`docs/limitations.md`](docs/limitations.md).

## Getting started

Node 24, Ollama for the local routes, and Docker for budgets and the ledger. The steps, the configs and every command
are in the [README](README.md#development).

## Decisions

Eight decision records, all accepted ([`docs/decisions/`](docs/decisions/README.md)); every call made at the
two build checkpoints is in [`DECISIONS.md`](DECISIONS.md), and what broke on the way in
[`FAILURES.md`](FAILURES.md). The design notes behind each part are in [`docs/learn/`](docs/learn/).

## Next (v1.1)

Routing by task difficulty, tools over MCP, and a hosted dashboard.

## Licence

[Apache 2.0](LICENSE).
