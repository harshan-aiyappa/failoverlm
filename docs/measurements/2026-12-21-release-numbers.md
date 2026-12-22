# Every NUMBERS row, rerun on the release code, 2026-12-21

The release gate asks for every row of [`NUMBERS.md`](../../NUMBERS.md) met and measured on the code being
released. All 26 were measured again, on one machine, in one session, on `main` at fc352b6. No earlier
record was changed: each row below points at its new record and keeps its earlier value.

**Result: 26 of 26 met.** One level inside a met row is not verified, as before: latency under load at 200
pairs in flight, where the harness's own noise (82 ms at p95) is twice the target. The row has been
judged to 100 pairs in flight since 14 Dec.

## What was measured

- **Code:** fc352b6, `main` after PR #36, a clean checkout: no tracked file changed at the start or the end
  of either part (the new records are the only new files). Since the last full rerun (14 Dec, on
  d134c8d), 14 code files changed, through PRs #27 (shutdown), #28 (unreadable request targets), #32 (the
  three v1 fixes: split numbers, a 429 rests only the model it limits, Google's retry hint) and #34 (the log
  name). *Corrected 22 Dec 2026: those are PR #32's three code changes. The three fixes approved for v1, as
  [`DECISIONS.md`](../../DECISIONS.md) names them, are split numbers redacted, older claims outside the README
  corrected (documents only), and a 429 resting only what it limits, with Gemini's wait read from the body.* Every row was last measured, in full, before some of that code existed; this run covers it.
- **Machine:** Apple M4 (Darwin arm64), Node 24.14.1. Valkey 9.0.3, Postgres 16.13 and grafana/otel-lgtm
  0.42.0 from the repo's `docker-compose.yml`, on loopback, under their own project name (the R4 check's
  stack). Ollama 0.18.3 on the same Mac (mistral, llama3, deepseek-coder 6.7B), temperature 0.
- **When:** part A (the fake provider) 14:12 to 14:31 UTC, latency first with the machine otherwise idle
  (the observability container stopped for it); part B (real local models) 14:31 to 14:53 UTC.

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
node redact-probe.ts <checkout>; node redact-probe-16.ts <checkout>           # in the security record
```

Part B, with real local models through Ollama:

```sh
npm run measure:joins
npm run eval:prompts -- --models mistral
docker compose --profile observability up -d && npm run measure:telemetry
```

## Before and after

"Before" is each row's last measurement (its date in brackets): the release candidate's, or later ones
on `main` or on the branch merged in PR #32.

| # | Row | Target | Before | Release code | Met |
|---|---|---|---|---|---|
| 1 | Failed requests, provider dies before the first token | 0 | 0 of 2,700 (14 Dec) | **0 of 2,700** | yes |
| 2 | Failed requests, provider dies mid-stream | 0 | 0 of 2,400 (14 Dec) | **0 of 2,400** | yes |
| 3 | Failed requests, mid-stream across dialects | 0 | 0 of 2,400 (14 Dec) | **0 of 2,400** | yes |
| 4 | Requests charged twice after a mid-stream failover | 0 | 0 of 300, three runs (14 Dec) | **0 of 300**, three runs | yes |
| 5 | Time to detect a stalled stream | limit + ≤ 50 ms | limit + 2 to 4 ms (14 Dec) | **limit + 1 to 4 ms** (median + 3) | yes |
| 6 | Requests sent while a circuit is open | 0 | 0 (14 Dec) | **0** | yes |
| 7 | Clean joins by prefill | ≥ 95% | 52 / 54, 96% (14 Dec) | **52 / 54, 96%** (instruction 45 / 54) | yes |
| 8 | Requests with cost, customer and feature recorded | 100% | 100%, three runs (14 Dec) | **100%**: 493 of 493, 516 of 516, 518 of 518 | yes |
| 9 | Requests started after the budget is used up | 0 | 0 of 50, three runs (14 Dec) | **0 of 50**, three runs | yes |
| 10 | Overspend past a cap | ≤ one request's max ($0.0040) | $0 (14 Dec) | **$0** in every burst | yes |
| 11 | The cap at 10× volume | 0 past, 0 double | 0, 0 (14 Dec) | **0, 0** | yes |
| 12 | Budget stuck in holds after crashes | 0 | 0%, three runs (14 Dec) | **0%**, three runs | yes |
| 13 | Adversarial inputs that change a decision | 0 of 30 | 0 of 30 (14 Dec) | **0 of 30** | yes |
| 14 | Planted personal data reaching a provider | 0 | 0 of 63 (15 Dec, branch) | **0 of 63**; 0 of 26 look-alikes touched | yes |
| 15 | Redaction time, 200,000 characters | ≤ 40 ms | 29 ms, worst of 20 shapes (15 Dec, branch) | **32.4 ms**, worst of 16 shapes × 15 runs | yes |
| 16 | Log lines holding content or a key | 0 | 0 (14 Dec) | **0** | yes |
| 17 | Time for a revoked key to stop working | ≤ 5 s | 5.000 s (14 Dec) | **5.000 s** | yes |
| 18 | Latency added, p50 / p95, first token | ≤ 15 / ≤ 40 ms | +7.3 / +9.1 with a fallback, +2.4 / +3.9 one target (14 Dec) | **+7.7 / +9.9**, **+2.3 / +4.1** | yes |
| 19 | Latency added under load, p95 | ≤ 40 ms | worst +19.2 first token, +23.9 whole answer, at 100 (14 Dec) | **worst +17.5, +19.1** at 100; 200 not verified (harness noise 82 ms) | yes, to 100 in flight |
| 20 | Task types through one interface | ≥ 3 | 3, 360 runs (14 Dec) | **3**, 360 runs, 0 upstream errors | yes |
| 21 | Outputs returned that break their schema or rules | 0 | 0 of 360 (14 Dec) | **0 of 360** (7 repaired; 6 before) | yes |
| 22 | Prompt changes compared ticket by ticket | every change | 3 of 3 (14 Dec) | **3 of 3** | yes |
| 23 | Recorded requests with full metadata | ≥ 100 | 210; 221 of 221 rows (14 Dec) | **210**; 221 of 221 rows | yes |
| 24 | Cost-versus-quality chart | 1 | 1, 60 tickets (14 Dec) | **1**, 60 tickets | yes |
| 25 | Requests followed from cost row to trace | 100% | 210 of 210 (14 Dec, `main` 7bf023e) | **210 of 210**, every span there | yes |
| 26 | Requests counted by the metrics, against requests sent | equal | 212 of 212 (14 Dec, `main` 7bf023e) | **212 of 212** | yes |

Records: [latency](2026-12-21-release-latency.md) (raw reports beside it), [failover](2026-12-21-failover.md),
[mid-stream](2026-12-21-midstream.md), [across dialects](2026-12-21-midstream-cross-dialect.md),
[money](2026-12-21-release-money.md), [security](2026-12-21-release-security.md), [joins](2026-12-21-joins.md),
[prompts](2026-12-21-prompts-mistral.md), [telemetry](2026-12-21-telemetry.md) and its
[chart](2026-12-21-cost-quality.svg).

## Findings

- **Redaction's margin is thinner.** 32.4 ms at worst against 40 ms, on `4111 ` repeated 40,000 times (29.8
  and 30.2 ms in the other two probe runs; 29.4 ms on 15 Dec). Met, but by 7.6 ms on an Apple M4; a slower
  machine could miss it at the largest message size.
- **Temperature 0 on local models didn't repeat across days.** The same Ollama (0.18.3, installed in March)
  and the same model files gave mistral source answers for the joins that were not word for word those of
  14 Dec, and one ticket (t57) answered differently by triage@3. On 14 Dec every per-ticket output matched 11
  Dec. t57's input was the same both times: its PAN is replaced the same way by the redactor before and after
  PR #32 (checked by running both versions on it). Why the outputs moved wasn't investigated; the quality
  rows are direction, not proof, as before.
- **One join had no continuation.** llama3 by prefill, prompt 2, cut at 25%: after "…HTML files.\n\n2." it
  returned an empty answer. The route had no third target, so the client got the text it had seen
  ("1. Minify and compress CSS, JavaScript, and HTML files.\n\n2.") and then an error chunk (`finish_reason: "error"`, code `upstream_error_event`), not a silent cut. Replayed
  with the gateway's log kept (`measure:joins` drops it): `attempt_end` on the source with
  `upstream_error_event`, then llama3's attempt `upstream_empty_answer` after 4.3 s. It is one of the two
  unclean prefill joins; the other is a restarted sentence (mistral, prompt 3).
- **At 200 pairs the harness was louder than on 14 Dec** (82 ms against 39–44 ms at p95), and one gateway
  run printed "OVER TARGET" (+128.1 ms). Not judged: the gateway's share can't be separated from the
  harness's own noise, the same rule as 14 Dec.

## Limitations

- **Reliability, money and security rows are against the fake provider,** which fails on command; real
  providers can't be made to fail 2,700 times in known ways. The fresh-clone check
  ([R4](2026-12-21-fresh-clone.md), the same day, on e061168: the same code) shows real failures (401, 503,
  a first-token timeout) failing over the same way, on a handful of requests.
- **Quality rows are on local models only** (Ollama, temperature 0), 60 synthetic tickets, 20 held out.
  Direction, not proof, and not repeatable word for word across days (above).
- **Latency:** one machine, loopback, the load generator on the same machine. Budgets, keys and telemetry
  off in the latency rows.
- **Telemetry:** the local `grafana/otel-lgtm` stack, one process.
- No paid provider was called; nothing here is a production measurement.
