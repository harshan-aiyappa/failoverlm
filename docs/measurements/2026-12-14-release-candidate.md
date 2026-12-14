# Every NUMBERS row, rerun on the release candidate, 2026-12-14

The release gate asks for every row of [`NUMBERS.md`](../../NUMBERS.md) measured on the code being
released. All 26 were measured again, on one machine, in one session, on the release candidate. No
earlier record was changed: each row below points at its new record and keeps its earlier value.

**Result: 25 of 26 met. One not met:** requests counted by the metrics, 211 of 212. The rerun found a
shutdown race in the gateway: the last request's SLI count and request span were dropped when the
gateway stopped while that request was still writing its ledger row. Fixed on its own branch with a
regression test (`fix/shutdown-drain`, PR #27), and measured again there: 212 of 212 counted and
210 of 210 traces with every span (run `s7-mxn4fp1r`). The row stays not met until that fix is merged and
measured on `main`.

**Update, after PR #27 was merged (14 Dec):** row 26 met on `main` (7bf023e): 212 of 212 counted,
210 of 210 traces with every span. See [Row 26 on `main`](#row-26-on-main-after-the-fix-was-merged) below.

## What was measured

- **Code:** 3387996, a clean checkout: no tracked file changed at the start or the end of either part
  (the new records are the only new files).
  `main` is now d134c8d, which differs from it only in docs (`src/`, `scripts/`, `test/`, `config/`,
  `prompts/`, `evals/`, `observability/`, `package*.json` and `docker-compose.yml` identical), so this is
  the code on `main`.
- **Machine:** Apple M4 (Darwin arm64), Node 24.14.1. Valkey 9.0.3, Postgres 16.13 and grafana/otel-lgtm
  0.42.0 from the repo's `docker-compose.yml`, on loopback. Ollama on the same Mac (mistral, llama3,
  deepseek-coder 6.7B), temperature 0.
- **When:** part A (the fake provider) 09:19 to 09:37 UTC, latency first with the machine otherwise idle;
  part B (real local models) 09:43 to 10:05 UTC.

## Commands, in run order

Part A, against the fake provider:

```sh
npm run measure:overhead -- [--self-check] [--fallback] [--concurrency N]   # 17 runs: see the latency record
npm run measure:failover -- --requests 300
npm run measure:midstream -- --requests 300 --stalls 10
npm run measure:midstream -- --requests 300 --stalls 0 --cross-dialect
npm run measure:money                                                         # three times
FAILOVERLM_REQUIRE_STORES=1 node --test --test-reporter=spec test/adversarial.test.ts \
  test/security-gateway.test.ts test/redact.test.ts test/security-parts.test.ts
node redact-probe.ts <checkout>                                               # in the security record
```

Part B, with real local models through Ollama:

```sh
npm run measure:joins
npm run eval:prompts -- --models mistral
docker compose --profile observability up -d && npm run measure:telemetry
```

## Before and after

"Before" is each row's last measurement before today's rerun (its date in brackets).

| # | Row | Target | Before | Release candidate | Met |
|---|---|---|---|---|---|
| 1 | Failed requests, provider dies before the first token | 0 | 0 of 2,700 (10 Dec) | **0 of 2,700** | yes |
| 2 | Failed requests, provider dies mid-stream | 0 | 0 of 2,400 (10 Dec) | **0 of 2,400** | yes |
| 3 | Failed requests, mid-stream across dialects | 0 | 0 of 2,400 (10 Dec) | **0 of 2,400** | yes |
| 4 | Requests charged twice after a mid-stream failover | 0 | 0 of 300, four runs (14 Dec, morning) | **0 of 300**, three runs | yes |
| 5 | Time to detect a stalled stream | limit + ≤ 50 ms | limit + 1 to 2 ms (10 Dec) | **limit + 2 to 4 ms** (median + 2) | yes |
| 6 | Requests sent while a circuit is open | 0 | 0 (10 Dec) | **0** | yes |
| 7 | Clean joins by prefill | ≥ 95% | 52 / 54, 96% (10 Dec) | **52 / 54, 96%**: all 108 joins the same, text and flags | yes |
| 8 | Requests with cost, customer and feature recorded | 100% | 100%, four runs (14 Dec, morning) | **100%**: 501 of 501, 507 of 507, 492 of 492 | yes |
| 9 | Requests started after the budget is used up | 0 | 0 of 50, four runs (14 Dec, morning) | **0 of 50**, three runs | yes |
| 10 | Overspend past a cap | ≤ one request's max ($0.0040) | $0 (14 Dec, morning) | **$0** in every burst | yes |
| 11 | The cap at 10× volume | 0 past, 0 double | 0, 0 (14 Dec, morning) | **0, 0** | yes |
| 12 | Budget stuck in holds after crashes | 0 | 0%, three runs (14 Dec, morning) | **0%**, three runs | yes |
| 13 | Adversarial inputs that change a decision | 0 of 30 | 0 of 30 (14 Dec, morning) | **0 of 30** | yes |
| 14 | Planted personal data reaching a provider | 0 | 0 of 34 (14 Dec, morning) | **0 of 34**; 0 of 14 look-alikes touched | yes |
| 15 | Redaction time, 200,000 characters | ≤ 40 ms | 23 ms, single runs (14 Dec, morning) | **23.1 ms**, worst of 5 | yes |
| 16 | Log lines holding content or a key | 0 | 0 (9 Dec) | **0** | yes |
| 17 | Time for a revoked key to stop working | ≤ 5 s | 5.000 s (9 Dec) | **5.000 s** | yes |
| 18 | Latency added, p50 / p95, first token | ≤ 15 / ≤ 40 ms | +7.4 / +9.0 with a fallback, +2.1 / +3.7 one target (14 Dec, morning) | **+7.3 / +9.1**, **+2.4 / +3.9** | yes |
| 19 | Latency added under load, p95 | ≤ 40 ms | worst +18.3 first token, +20.9 whole answer, at 100 (14 Dec, morning) | **worst +19.2, +23.9** at 100; 200 not judged (harness noise 39–44 ms) | yes, to 100 in flight |
| 20 | Task types through one interface | ≥ 3 | 3, 360 runs (11 Dec) | **3**, 360 runs, 0 upstream errors | yes |
| 21 | Outputs returned that break their schema or rules | 0 | 0 of 360 (11 Dec) | **0 of 360** (6 repaired, as before) | yes |
| 22 | Prompt changes compared ticket by ticket | every change | 3 of 3 (11 Dec) | **3 of 3**, the same p-values | yes |
| 23 | Recorded requests with full metadata | ≥ 100 | 150; 161 of 161 rows (9 Dec) | **210**; 221 of 221 rows | yes |
| 24 | Cost-versus-quality chart | 1 | 1, 40 tickets (9 Dec) | **1**, 60 tickets | yes |
| 25 | Requests followed from cost row to trace | 100% | 150 of 150 (9 Dec) | **210 of 210** (209 with every span: see row 26) | yes |
| 26 | Requests counted by the metrics, against requests sent | equal | 152 of 152 (9 Dec) | **211 of 212** | **no** |

Records: [latency](2026-12-14-rc-latency.md) (raw reports beside it), [failover](2026-12-14-failover.md),
[mid-stream](2026-12-14-midstream.md), [across dialects](2026-12-14-midstream-cross-dialect.md),
[money](2026-12-14-rc-money.md), [security](2026-12-14-rc-security.md), [joins](2026-12-14-joins.md),
[prompts](2026-12-14-prompts-mistral.md), [telemetry](2026-12-14-telemetry.md) and its
[chart](2026-12-14-cost-quality.svg).

## Row 26: the shutdown race

`measure:telemetry` sends its traffic, then stops the gateway (SIGTERM) so it flushes its last spans and
metrics, then checks. The last streamed chat (`flaky-29`) is in the ledger, logged and on a trace, but its
SLI count and its request span never reached Prometheus and Tempo, not even after the gateway had exited.
The two requests sent after it were counted.

The cause: on SIGTERM the gateway closes the server, and once every connection is closed it closes the
stores and shuts telemetry down. A streamed chat's client has its whole answer, and its connection
closes, before the request is done: the gateway still settles its budget hold and writes its ledger row,
and only then logs it, counts it and ends its span. A stop in that gap shuts telemetry down first, so the
count and the span are dropped; the stores could close under the ledger write too (not seen: the ledger
rows were all written).

Reproduced: a throwaway gateway (budgets, ledger and telemetry on), three streamed chats, SIGTERM straight
after the last one, 10 times: the last request's count lost 2 times in 10; with the SIGTERM sent the
moment the client has read the last answer, 10 times in 10. On the fix branch, the same: 0 lost in 10.
The fix and its test are in their own pull request; until it is merged, row 26 is not met on `main`.

## Row 26 on `main`, after the fix was merged

Added 14 Dec, after Harshan merged PR #27 (`main` at 7bf023e). Nothing above was changed.

A fresh worktree of 7bf023e, `npm ci`, nothing else changed: `FAILOVERLM_REQUIRE_STORES=1 npm run check`
592 of 592 (and CI, run 49282111948, 592 of 592). `npm run measure:telemetry`, run `s7-mxn89iop`:
**212 of 212 counted** (180 prompt runs, 32 chats) and **210 of 210 traces with every span**; the ledger
221 rows, every field filled, no duplicate attempt and no gap; no budget hold left open. The shutdown
repro on `main`: the request in flight when SIGTERM lands was logged 10 times in 10, with no
`stopping_with_requests_running`. Row 26 is met; 26 of 26. The other 24 rows stand from this record:
PR #27 changed only how the gateway stops, and they weren't measured again on 7bf023e.
[Record](2026-12-14-telemetry-main-7bf023e.md).

## Limitations

- **Reliability, money and security rows are against the fake provider,** which fails on command; real
  providers can't be made to fail 2,700 times in known ways. The fresh-clone check
  ([R4](2026-12-14-fresh-clone.md)) shows real failures (401, 429, 503, a first-token timeout) failing
  over the same way, on a handful of requests.
- **Quality rows are on local models only** (Ollama, temperature 0), 60 synthetic tickets, 20 held out.
  Direction, not proof; the per-ticket outputs repeated exactly, which says the run is deterministic, not
  that the accuracy would hold on other tickets.
- **Latency:** one machine, loopback, the load generator on the same machine. At 200 requests in flight
  the harness's own noise (39–44 ms at p95) is about the target, so that level isn't judged. Budgets,
  keys and telemetry off in the latency rows.
- **Telemetry:** the local `grafana/otel-lgtm` stack, one process.
- No paid provider was called; nothing here is a production measurement.
