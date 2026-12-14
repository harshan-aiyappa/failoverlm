# Telemetry on real traffic, and cost against quality, 2026-12-14

**Measured on `main` after the shutdown fix was merged** (`main` at 7bf023e, the merge of PR #27; a fresh worktree,
`npm ci`, nothing changed). This is the run that closes F22 and M6 and meets NUMBERS row 26 on `main`. The same
run on the release candidate counted 211 of 212 (`2026-12-14-telemetry.md`); on the fix branch before the merge,
212 of 212 (`2026-12-14-telemetry-shutdown-fix.md`). The results below are as the script wrote them; only the
chart's file name changed, so the three records can sit side by side.

Run `s7-mxn89iop`: `npm run measure:telemetry`. The gateway as its own process (scripts/gateway.ts), with OpenTelemetry on
(OTLP/HTTP to the local `grafana/otel-lgtm` stack), budgets, the Postgres ledger and a tenant key made for the run and revoked after it.
Local models through Ollama on this Mac; the fake provider for the route that breaks. Synthetic tickets only (evals/tickets.jsonl).

## Traffic

| What | Requests |
|---|---:|
| ticket-triage@3 on mistral | 60 |
| ticket-triage@3 on llama3 | 60 |
| ticket-triage@3 on deepseek-coder:6.7b | 60 |
| Streamed chats, first target breaks mid-stream | 30 |
| Refused by the gateway (no key; bad body) | 2 |
| **Total** | **212** |

## Checked four ways

| Check | Result |
|---|---|
| Ledger rows for the run | 221 (repair calls and failover continuations are rows of their own) |
| … with every field filled: tenant, key, feature, route, provider, model, tokens, shadow cost, trace id, and prompt id and version on prompt runs | 221 of 221 |
| Requests whose rows all share one trace id | 210 of 210 |
| Traces found in Tempo by the ledger's trace id | 210 of 210 |
| … with the spans expected (request, attempt; prompt run and checks for prompt runs) | 210 of 210 |
| Spans per trace | median 4, most 6 |
| Requests counted by Prometheus (failoverlm_requests_total, this run) | 212 of 212 sent: 180 prompt runs, 32 chats |
| Failovers: Prometheus / logs | 10 / 10 |
| Fallbacks (answered by the route's second target from the start) | 20 |
| Breaker changes | closed → open: 1 |
| Prompt runs repaired (Prometheus) | 1 |
| Request log lines with a trace id | 212 of 212 |
| Log lines with ticket text in them | 0 of 1079 |

Requests by outcome, as Prometheus counted them:

| Kind | Outcome | SLI | Requests |
|---|---|---|---:|
| prompt | ok | good | 177 |
| chat | ok | good | 30 |
| prompt | output_truncated | bad | 2 |
| prompt | repaired | good | 1 |
| chat | unauthorized | excluded | 1 |
| chat | invalid_request | excluded | 1 |

## Cost against quality

![ticket-triage@3: right answers against cost on three local models](2026-12-14-cost-quality-main-7bf023e.svg)

| Model | All three right | 95% interval | OK first time | Repaired | Failed | Tokens a run | Cost per 1,000 runs | Median | p95 |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| mistral | 45/60 | 63–84% | 60 | 0 | 0 | 274 | $0.0623 | 2.5 s | 3.0 s |
| llama3 | 46/60 | 65–86% | 60 | 0 | 0 | 250 | $0.0533 | 1.8 s | 2.1 s |
| deepseek-coder:6.7b | 26/60 | 32–56% | 57 | 1 | 2 | 309 | $0.0713 | 2.2 s | 5.3 s |

Cost is the shadow price (shadow-0.15-0.60) on each model's measured tokens: one price for all three, so the
differences are token differences (prompt length in each model's tokenizer, answer length, repairs), not price differences.
Personal data in the tickets was redacted before the models saw it (the route default since S6).

## Checked by hand on `main` (not written by the script)

| Check | Result |
|---|---|
| `FAILOVERLM_REQUIRE_STORES=1 npm run check` on the fresh worktree | 592 of 592 tests, exit 0 (GitHub Actions on `main`: run 49282111948, 592 of 592) |
| Ledger rows for the run (SQL on `attempts`) | 221: 181 prompt-run rows, 40 chat rows |
| Client requests with rows | 210: 180 prompt runs, 30 chats (the repair call's row has its own id, `…-t07.repair`, and shares t07's trace) |
| Duplicate (request id, attempt number) pairs | 0 |
| Rows without a trace id; requests whose rows have more than one trace id | 0; 0 |
| Gaps in attempt numbers | 0 |
| Budget holds left open in Valkey for the day | 0 (no `:exp` set for 2026-12-14) |
| Shutdown repro: one streamed chat in flight when SIGTERM lands, 10 runs on the fake provider | 10 of 10 logged the request after `stopping`; 0 `stopping_with_requests_running`; 0 errors |
