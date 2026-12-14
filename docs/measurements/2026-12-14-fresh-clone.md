# Fresh-clone check (R4), 2026-12-14

`main` at d134c8d, cloned fresh from GitHub, installed, checked, and run as a gateway with budgets, the
ledger and telemetry on, sending real requests to OpenRouter, Google's Gemini API (through the native
Gemini adapter) and Ollama, plus one hosted request made to fail on purpose, to see the fallback
answer. Mocks don't count here: every provider call below went to the real service. 09:37 to 10:19 UTC,
then two more Gemini requests and one direct call to Google, 10:32 to 10:34.

**Result: three of the four acceptance criteria met; Gemini not met.** Google's free tier answered none
of 22 calls (16 × 503 "high demand", 3 × no first token in time, 3 × 429). The 429s are its daily quota:
the free tier allows 20 requests a day per project per model, and 14 Dec's was used up (Google's own
answer to a direct call at 10:33: `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, 20, retry in
77,186 s, that is after 08:00 UTC on 15 Dec). R4 stays in progress until Gemini answers through the
gateway on this check.

| Criterion | Result |
|---|---|
| OpenRouter: a real request, its answer, usage accounting and a trace | **Met** (request 9) |
| Gemini: a real Google request through the native adapter, its answer, usage accounting and a trace | **Not met**: 22 calls, 0 answers (requests 4, 7, 10, 11 to 19) |
| Ollama: a successful local request | **Met** (request 1) |
| Fallback: a failed hosted request, then a successful fallback, verified independently | **Met** (request 5, and the direct call below); also 4 real ones (requests 2, 4, 7, 10) |

## Environment

Apple M4 (Darwin arm64), Node 24.14.1, npm 11.11.0. Valkey 9.0.3, Postgres 16.13 and grafana/otel-lgtm
0.42.0 (Tempo, Prometheus) from the repo's `docker-compose.yml`, on loopback. Ollama on the same Mac with
mistral and llama3. Hosted providers on free tiers only: an OpenRouter free account (free models), and a
Google AI Studio free key. The keys came from a local `.env` outside the clone (`node --env-file`); the
clone itself has no `.env`.

## Steps

| Step | Result |
|---|---|
| `git clone` from GitHub, `git checkout d134c8d` | 238 tracked files; no `.env` in the clone |
| `npm ci` | 141 packages, exit 0 |
| `FAILOVERLM_REQUIRE_STORES=1 npm run check` (typecheck, lint, tests with Valkey, Postgres and Docker required) | exit 0: **589 tests, 589 pass, 0 fail, 0 skipped, 0 to-do** |
| Gateway: `node scripts/gateway.ts --config <config below>`, port 8099, telemetry to the local collector | listening; budgets on, telemetry on, 6 prompts |
| Requests: streamed chat completions, one at a time, feature `r4` | below |
| Evidence: the ledger (`attempts`) by request ID, Tempo by the row's trace ID, Prometheus by the run's `service.instance.id`, the gateway's log | below |

## Configuration

`config/failoverlm.budgets.example.json` as shipped, with the port set to 8099 and the fake provider on
8797, plus, unchanged from `config/failoverlm.gemini.example.json`, the `gemini` provider (first-token
limit **60 s**) and the `gemini-free` route (deadline **120 s**; Gemini, then local mistral). The global
defaults stay 10 s and 60 s. Added for this check only:

| Added | What | Why |
|---|---|---|
| Provider `openrouter-badkey` | OpenRouter's URL, its key from a variable holding a made-up value | A hosted request that fails every time, on purpose (401) |
| Route `fallback-check` | `openrouter-badkey` gemma-4-26b, then local mistral | The forced failure, then the fallback |
| Route `openrouter-alt` | gemma-4-31b, then nemotron-3.5-lightning (both free) | Other free models, in case the example's gemma-4-26b is rate-limited |
| Routes `or-*` (second gateway run) | One free OpenRouter model each | See "OpenRouter's 429s" below |
| Provider and route `gemini-patient` | Gemini alone, first-token limit 110 s, deadline 120 s | A second chance for Gemini when it is slower than the example's 60 s |
| Prices for the added targets | $0 (free tiers) | With budgets on, every target needs a price |

The gateway ran twice: run 1 (`r4-20261214T093802`) with the routes above except `or-*`, run 2
(`r4-20261214T094105`) with the `or-*` routes added, restarted so the account rest from run 1 was gone.

## Requests

The prompt: "R4 fresh-clone check: in one sentence, say why an LLM gateway needs a fallback route."
Times are the client's: first answer text and the whole answer.

| # | UTC | Route | Client got | First text / total | Answered by | Ledger (by request ID) | Trace (Tempo) |
|---|---|---|---|---|---|---|---|
| 1 | 09:38:12 | `default` (local only) | 200, 210 characters, `[DONE]` | 4.8 / 6.9 s | **Ollama mistral** | 1 row: ok, 28 in / 44 out, usage exact, shadow 31 µ$ | 2 spans: request, `chat mistral` |
| 2 | 09:38:19 | `hosted-free` | 200 | 0.8 / 2.8 s | mistral, after **gemma-4-26b: 429** (OpenRouter, 609 ms) | 1 row: mistral ok, exact (the 429 attempt got no text, so no row) | 3 spans: the gemma call in error (`upstream_rate_limited`), mistral ok |
| 3 | 09:38:21 | `openrouter-alt` | **429** `upstream_rate_limited` in 21 ms | — | nobody: both models skipped, the OpenRouter account resting after request 2's 429 | none | — |
| 4 | 09:38:21 | `gemini-free` | 200 | 11.0 / 12.6 s | mistral, after **Gemini 503, 503** (7.1 s, 3.5 s) | 1 row: mistral ok | 4 spans: two Gemini calls in error (HTTP 503), mistral ok |
| 5 | 09:38:34 | `fallback-check` | 200 | 0.2 / 2.6 s | mistral, after **OpenRouter 401** in 62 ms (`provider_auth_failed` logged) | 1 row: mistral ok, attempt 2 | 3 spans: the OpenRouter call in error, mistral ok |
| 6 | 09:39:34 | `openrouter-alt` | **429** in 0.2 s | — | nobody: gemma-4-31b 429 (161 ms), so nemotron skipped | none | — |
| 7 | 09:39:35 | `gemini-free` | 200 | 55.8 / 57.7 s | mistral, after **Gemini 503** (11.4 s) **and 503** (44.2 s) | 1 row: mistral ok | 4 spans |
| 8 | — | — | — | — | (gateway restarted: run 2) | — | — |
| 9 | 09:41:08 | `or-nemotron-lightning` | 200, 231 characters, `[DONE]` | 4.0 / 4.1 s | **OpenRouter, nvidia/nemotron-3.5-lightning:free** | 1 row: ok, **38 in / 563 out (523 reasoning), usage exact**, price `openrouter-free` $0, shadow 344 µ$ | 2 spans: request, `chat nvidia/nemotron-3.5-lightning:free` with the usage on it |
| 10 | 09:41:17 | `gemini-free` | 200 | 71.8 / 74.2 s | mistral, after **Gemini 503** (11.3 s) and **no first token in 60 s** (60,006 ms) | 2 rows: Gemini `broken`, `first_token_timeout`, 26 in estimated, $0; mistral ok, exact; one trace ID | 4 spans |
| 11 | 09:42:40 | `gemini-patient` | **502** in 31.0 s | — | nobody: Gemini 503, 503 | none (neither attempt got text) | — |
| 12–17 | 09:48 to 10:18, every 5 min | `gemini-patient` | 504 once (deadline), then 502 | — | nobody: Gemini 503 ×9, no first token in 90.7 s (cut by the 120 s deadline) and in 110 s, then **429** | 1 row each for the two timeouts (`broken`, input estimated, $0); none for the 503s and the 429 | the two with rows: 3 and 2 spans |
| 18 | 10:32:48 | `gemini-free` | 200 | 7.6 / 9.6 s | mistral, after **Gemini 503** (4.4 s) **and 429** (112 ms) | 1 row: mistral ok, attempt 3, 28 in / 47 out, exact | 4 spans: two Gemini calls in error, mistral ok |
| 19 | 10:33:03 | `gemini-patient` | **429** `upstream_rate_limited` in 0.4 s | — | nobody: Gemini 429 (329 ms) | none | — |

Prometheus counted every request: run 1, **7 of 7** (5 good; 2 bad, requests 3 and 6, `upstream_rate_limited`);
run 2, **11 of 11** (3 good; 8 bad: 4 `upstream_status`, 1 `deadline_exceeded`, 1 `first_token_timeout`, 2
`upstream_rate_limited`; 9 of 9 before requests 18 and 19). Fallbacks counted in run 1: 4 (requests 2, 4, 5, 7).

The gateway's log, both runs: 186 lines, metadata only. No line holds the prompt text, a real API key or
the made-up key. Every Gemini attempt is logged with its outcome and status (22: 503 ×16, no first token
×3, 429 ×3); checked again after request 19, still no prompt text or key in the log. Another process on this Mac sent `GET /` to port 8099 about every 25 s (111 of the 186 lines; 404, no
body); it isn't part of the check.

## The fallback, verified independently

The same request straight to OpenRouter with the made-up key, outside the gateway:
`HTTP 401 in 0.07 s`, `{"error":{"message":"Missing Authentication header","code":401}}`. So request 5's
first attempt really failed at OpenRouter, and mistral's answer is the fallback, as the log
(`upstreamStatus: 401`, `provider_auth_failed`), the trace (an error span, then an ok one) and the ledger
(mistral at attempt 2) say.

## Gemini's 429, read directly

One call straight to Google with the same key, outside the gateway, at 10:33:34 UTC (`generateContent`,
gemini-flash-latest): `HTTP 429 in 0.2 s`, `RESOURCE_EXHAUSTED`, "You exceeded your current quota";
quota metric `generate_content_free_tier_requests`, quota `GenerateRequestsPerDayPerProjectPerModel-FreeTier`,
value 20; `RetryInfo` 77,186 s; no `Retry-After` header. So the 429s are the free tier's daily limit, not
the gateway, and Gemini can be tried again on this check after 08:00 UTC on 15 Dec.

## What it showed

- **Fresh clone to running gateway works as documented:** clone, `npm ci`, the check green with the stores
  required, the example configs accepted as shipped.
- **OpenRouter, through the gateway:** a real free model answered, with OpenRouter's own usage (reasoning
  tokens included) on the ledger row, the shadow cost computed, and a trace. The ledger, the trace and
  Prometheus agree.
- **Failover on real failures, not just the fake's:** a 401, an upstream 429, Gemini 503s and a real
  first-token timeout each moved to the next target; the client got 200 and a whole answer every time a
  target answered; the attempt that timed out is on the ledger with its estimated input, as designed.
- **Gemini: not shown today.** Google's free tier refused or stalled all 22 calls between 09:38 and 10:33
  UTC, and by the end its daily quota was used up (above). The adapter itself was checked against Google that morning (one recorded stream, ten calls, and
  Gemini answering the example route through the gateway at 41.8 s:
  [2026-12-14-gemini.md](2026-12-14-gemini.md)), but R4 asks for it on this check, so it stays open.

## Limitations and findings

- **OpenRouter's 429s rest the whole account.** The gateway treats any 429 as the account's quota and
  rests every model on that provider for the Retry-After time (30 s by default). OpenRouter's free models
  are rate-limited per model upstream, so one rate-limited model kept the route's next OpenRouter model
  from being tried (requests 3 and 6). A route with a target on another provider still falls back to it
  (request 2); one with only OpenRouter models answers 429 (requests 3 and 6). Not
  changed in v1; noted for Harshan as a v1.1 candidate (rest the model, not the account, when the
  provider says the limit is upstream).
- **Free tiers decide what this check can show.** The example's gemma-4-26b returned 429 every time it
  was tried (3 of 3 on 8 to 10 Dec, and again here); Gemini's free tier went from answering in 31 to 42 s (morning) to refusing (this window).
  It allows 20 requests a day per model, and the gateway retries a 503 once, so in a busy hour each
  request makes two calls; whether Google counts its own 503s against the quota isn't shown here.
- **Google's 429 gives its wait in the body, not in a header.** Its `RetryInfo` said 77,186 s and it sent
  no `Retry-After`; the gateway reads only the header (`src/routing/attempt.ts`), so after a Google 429 it
  rests Gemini for its default 30 s. Until the quota resets, each request after that rest spends a fast
  429 before the fallback (requests 18 and 19 got theirs in 112 and 329 ms): wasted calls, not wrong
  answers. Not changed in v1; noted for Harshan as a v1.1 candidate (read `RetryInfo` in the Gemini
  dialect, still capped at the 10-minute rest).
- One machine, loopback, one request at a time: this is a working check, not a load or availability
  measurement. Paid providers were not called.
