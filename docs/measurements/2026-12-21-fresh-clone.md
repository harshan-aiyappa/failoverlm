# Fresh-clone check (R4), 2026-12-21

`main` at e061168, cloned fresh from GitHub, installed, checked, and run as a gateway with budgets, the
ledger and telemetry on, sending real requests to Ollama, OpenRouter and Google's Gemini API (through the
native Gemini adapter), plus one hosted request made to fail on purpose, to see the fallback. 13:25 to
14:02 UTC. The first check ([14 Dec](2026-12-14-fresh-clone.md)) met three of the four criteria; Gemini
answered none of 22 calls.

**Result: all four acceptance criteria met.** Gemini answered on `gemini-flash-lite-latest`. The shipped
example's model, `gemini-flash-latest`, answered none of 14 calls in 34 minutes (13 × HTTP 503, 1 × no first
token in 110 s). The criterion names no model; which one answered is stated wherever R4 is counted.

| Criterion | Result |
|---|---|
| OpenRouter: a real request, its answer, usage accounting and a trace | **Met** (request 3) |
| Gemini: a real Google request through the native adapter, its answer, usage accounting and a trace | **Met** (request 10, `gemini-flash-lite-latest`) |
| Ollama: a successful local request | **Met** (request 1) |
| Fallback: a failed hosted request, then a successful fallback, verified independently | **Met** (request 2, and the direct call below) |

## Environment

Apple M4 (Darwin arm64), Node 24.14.1, npm 11.11.0, Docker 29.10.1. Valkey 9.0.3, Postgres 16.13 and
grafana/otel-lgtm 0.42.0 from the clone's `docker-compose.yml`, on loopback, under their own project name
(`docker compose -p failoverlm-r4 --profile observability up -d`): new containers and an empty ledger,
nothing shared with another checkout's stack. Ollama on the same Mac, model mistral. Hosted
providers on free tiers only: an OpenRouter free account (free models) and a Google AI Studio free key. The
keys came from a local `.env` outside the clone (`node --env-file`); the clone itself has no `.env`.

## Steps

| Step | Result |
|---|---|
| `git clone` from GitHub (`main`, e061168) | 273 tracked files; no `.env` in the clone |
| `npm ci` | 141 packages, 0 vulnerabilities |
| `FAILOVERLM_REQUIRE_STORES=1 npm run check` (typecheck, lint, tests with Valkey, Postgres and Docker required) | exit 0: **653 tests, 653 pass, 0 fail, 0 skipped, 0 to-do** |
| Gateway: `node scripts/gateway.ts --config <config below>`, port 8099, telemetry to the local collector | listening; budgets on, telemetry on, 6 prompts |
| Requests: streamed chat completions, one at a time, feature `r4` | below |
| Evidence: the ledger (`attempts`) by request ID, Tempo by the row's trace ID, Prometheus by the run's `service.instance.id`, the budget counters in Valkey, the gateway's log | below |

## Configuration

`config/failoverlm.budgets.example.json` as shipped, with the port set to 8099 and the fake provider on
8797, plus, unchanged from `config/failoverlm.gemini.example.json`, the `gemini` provider (first-token limit
60 s) and the `gemini-free` route (deadline 120 s; Gemini, then local mistral). Added for this check only:

| Added | What | Why |
|---|---|---|
| Provider `openrouter-badkey` | OpenRouter's URL, its key from a variable holding a made-up value | A hosted request that fails every time, on purpose (401) |
| Route `fallback-check` | `openrouter-badkey` gemma-4-26b, then local mistral | The forced failure, then the fallback |
| Route `openrouter-alt` | gemma-4-31b, then nemotron-3.5-lightning (both free) | A free OpenRouter model, with a second behind it |
| Provider and route `gemini-patient` | Gemini alone, first-token limit 110 s, deadline 120 s; model `gemini-flash-latest` | A longer wait for the free tier's slow first token |
| Route `gemini-lite` (run 2 only) | The same provider, model `gemini-flash-lite-latest` | After 34 minutes of 503s from `gemini-flash-latest` |
| Prices for the added targets | $0 (free tiers) | With budgets on, every target needs a price |

The gateway ran twice: run 1 (`r4-20261221T132948`) with the routes above except `gemini-lite`, run 2
(`r4-20261221T140047`) with it added. Each run was stopped with SIGTERM, so it flushed its metrics and spans.

## Requests

The prompt: "R4 fresh-clone check: in one sentence, say why an LLM gateway needs a fallback route."
Times are the client's: first answer text and the whole answer.

| # | UTC | Route | Client got | First text / total | Answered by | Ledger (by request ID) | Trace (Tempo) |
|---|---|---|---|---|---|---|---|
| 0 | 13:25:45 | `gemini-free` (before the stack was up) | 502 in 8.5 s | — | nobody: Gemini 503 (7.5 s), 503 (0.9 s); Ollama not running yet | (no ledger in that run) | (no telemetry in that run) |
| 1 | 13:30:05 | `default` (local only) | 200, `[DONE]` | 20.6 / 22.7 s | **Ollama mistral** (loading the model took 12.6 s, Ollama's log) | 1 row: ok, 28 in / 46 out, usage exact, shadow 32 µ$ | 2 spans: request, `chat mistral` |
| 2 | 13:30:28 | `fallback-check` | 200, `[DONE]` | 0.6 / 2.8 s | mistral, after **OpenRouter 401** in 0.4 s (`provider_auth_failed` logged) | 1 row: mistral ok, attempt 2, 28 in / 52 out, exact | 3 spans: the OpenRouter call in error, mistral ok |
| 3 | 13:30:30 | `openrouter-alt` | 200, `[DONE]` | 1.4 / 2.2 s | **OpenRouter, google/gemma-4-31b-it:free** | 1 row: ok, 23 in / 39 out, usage exact, price `openrouter-free` $0, shadow 27 µ$ | 2 spans: request, `chat google/gemma-4-31b-it:free` |
| 4 | 13:30:42 | `gemini-patient` | 502 in 9.3 s | — | nobody: Gemini 503 (3.2 s), 503 (6.0 s) | none (a refused call gets no row) | not looked up |
| 5 | 13:35:59 | `gemini-patient` | 502 in 112.2 s | — | nobody: Gemini 503 (1.9 s), then **no first token in 110 s** | 1 row: `broken`, `first_token_timeout`, 26 in, estimated, $0 (the timeout's input-only row, by design) | not looked up |
| 6–9 | 13:42 to 13:59, about every 5 min | `gemini-patient` | 502 | — | nobody: Gemini 503 twice each (0.4 to 64.1 s) | none (refused calls) | not looked up |
| 10 | 14:00:55 | `gemini-lite` | 200, `[DONE]` | 39.1 / 39.3 s | **Gemini, gemini-flash-lite-latest** | 1 row: ok, 23 in / 33 out, **usage exact**, price `gemini-free-tier` $0, shadow 24 µ$ | 2 spans: request, `chat gemini-flash-lite-latest` with the usage on it (23 in, 33 out, not estimated) |

The answer to request 10: "An LLM gateway needs a fallback route to automatically reroute traffic to an
alternative model or provider when the primary service fails, ensuring high availability and uninterrupted
application performance."

The ledger has no row for a refused call (a 401 or a 503 before any text): such a call is assumed free, its
hold released, and it is in the log. Prometheus counted every request: run 1, **9 of 9** (3 good; 6 bad: 5 `upstream_status`, 1
`first_token_timeout`), 1 fallback (`fallback-check`); run 2, **1 of 1** (good). Request 0 ran before the
stack, on the Gemini example alone (port 8099, nothing else changed), with no telemetry.

The budget counters after both runs: 0 held, 123 µ$ spent, the sum of the five rows' shadow costs
(32 + 36 + 27 + 4 + 24); every hold settled.

The gateway's log, all three runs: 141 lines, metadata only. No line holds the prompt text, a real API key
or the made-up key. Every Gemini attempt is logged with its outcome and status. Another process on this
Mac sent `GET /` to port 8099 every few seconds (86 of the 141 lines; 404, no body), as on 14 Dec; it isn't
part of the check.

## The fallback, verified independently

The same request straight to OpenRouter with the made-up key, outside the gateway: `HTTP 401 in 0.07 s`,
`{"error":{"message":"User not found.","code":401}}`. So request 2's first attempt really failed at
OpenRouter, and mistral's answer is the fallback, as the log (`upstreamStatus: 401`,
`provider_auth_failed`), the trace (an error span, then an ok one) and the ledger (mistral at attempt 2) say.

## Gemini: 14 calls on one model, then one on another

`gemini-flash-latest`, the model in the shipped example, got 14 calls between 13:25 and 13:59: 13 HTTP 503s
and one first token not sent in 110 s. The gateway behaved as designed each time: one quick retry after a
503, then the next target or a 502 when there was none. The 503s' bodies weren't kept (the gateway logs no
bodies); on 14 Dec Google's 503 said "high demand". After that, one call to `gemini-flash-lite-latest`, the
same key, adapter and provider settings, answered. 15 Gemini calls in all, within the free tier's 20 a day
per model. The models the key may call were also listed once (`GET /v1beta/models`, not a generate call).

## What it showed

- **Fresh clone to running gateway works as documented:** clone, `npm ci`, the check green with the stores
  required, then a gateway with budgets, ledger and telemetry.
- **Gemini through the native adapter, end to end:** a real Google stream, read by the Gemini dialect,
  answered the caller in OpenAI's shape, its usage exact on the ledger row and on the span, counted in
  Prometheus, its hold settled.
- **Failover on real failures:** a 401 and real Gemini 503s and a first-token timeout handled as designed.

## Limitations and findings

- **The shipped Gemini example's model didn't answer today.** The Gemini criterion was met on
  `gemini-flash-lite-latest`; `config/failoverlm.gemini.example.json` is unchanged. The example's model
  answered through the gateway on 14 Dec ([record](2026-12-14-gemini.md)), but not on a fresh clone.
- Free tiers only, one Mac, one afternoon. On 14 Dec Google's free tier answered in 31 to 52 s, sometimes
  over 60 s; on 14 Dec (the first fresh clone) and today it refused most calls. A demo on it needs a fallback.
- The 503 bodies weren't captured, so "high demand" today is not verified.
- No paid provider was called; nothing here is a production measurement.
