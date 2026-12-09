# Telemetry on real traffic, and cost against quality, 2026-12-09

Run `s7-mxftspkt`: `npm run measure:telemetry`. The gateway as its own process (scripts/gateway.ts), with OpenTelemetry on
(OTLP/HTTP to the local `grafana/otel-lgtm` stack), budgets, the Postgres ledger and a tenant key made for the run and revoked after it.
Local models through Ollama on this Mac; the fake provider for the route that breaks. Synthetic tickets only (evals/tickets.jsonl).

## Traffic

| What | Requests |
|---|---:|
| ticket-triage@3 on mistral | 40 |
| ticket-triage@3 on llama3 | 40 |
| ticket-triage@3 on deepseek-coder:6.7b | 40 |
| Streamed chats, first target breaks mid-stream | 30 |
| Refused by the gateway (no key; bad body) | 2 |
| **Total** | **152** |

## Checked four ways

| Check | Result |
|---|---|
| Ledger rows for the run | 161 (repair calls and failover continuations are rows of their own) |
| … with every field filled: tenant, key, feature, route, provider, model, tokens, shadow cost, trace id, and prompt id and version on prompt runs | 161 of 161 |
| Requests whose rows all share one trace id | 150 of 150 |
| Traces found in Tempo by the ledger's trace id | 150 of 150 |
| … with the spans expected (request, attempt; prompt run and checks for prompt runs) | 150 of 150 |
| Spans per trace | median 4, most 6 |
| Requests counted by Prometheus (failoverlm_requests_total, this run) | 152 of 152 sent: 120 prompt runs, 32 chats |
| Failovers: Prometheus / logs | 10 / 10 |
| Fallbacks (answered by the route's second target from the start) | 20 |
| Breaker changes | closed → open: 1 |
| Prompt runs repaired (Prometheus) | 0 |
| Request log lines with a trace id | 152 of 152 |
| Log lines with ticket text in them | 0 of 778 |

Requests by outcome, as Prometheus counted them:

| Kind | Outcome | SLI | Requests |
|---|---|---|---:|
| prompt | ok | good | 119 |
| chat | ok | good | 30 |
| prompt | output_check_failed | bad | 1 |
| chat | unauthorized | excluded | 1 |
| chat | invalid_request | excluded | 1 |

## Cost against quality

![ticket-triage@3: right answers against cost on three local models](2026-12-09-cost-quality.svg)

| Model | All three right | 95% interval | OK first time | Repaired | Failed | Tokens a run | Cost per 1,000 runs | Median | p95 |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| mistral | 32/40 | 65–90% | 40 | 0 | 0 | 269 | $0.0614 | 2.3 s | 2.7 s |
| llama3 | 31/40 | 62–88% | 40 | 0 | 0 | 247 | $0.0526 | 1.8 s | 2.1 s |
| deepseek-coder:6.7b | 17/40 | 29–58% | 39 | 0 | 1 | 311 | $0.0723 | 2.2 s | 5.0 s |

Cost is the shadow price (shadow-0.15-0.60) on each model's measured tokens: one price for all three, so the
differences are token differences (prompt length in each model's tokenizer, answer length, repairs), not price differences.
Personal data in the tickets was redacted before the models saw it (the route default since S6).
## What it shows

- **Every request can be followed from any one of its records.** A cost row gives the trace (150 of
  150 found in Tempo, each with the spans expected); a log line gives the same trace id (152 of 152);
  the metrics count exactly what was sent (152 of 152). The two refusals have a trace and a log line
  but no ledger row: nothing was spent.
- **The first dashboard was wrong, and the numbers above weren't.** It read 100% good when one prompt
  run of 150 had failed its checks (99.33%). Two Prometheus behaviours: an OpenTelemetry counter's
  first value is its first sample, so `increase()` saw nothing for a series born late in the run (the
  one failure, every chat); and `increase()` extrapolates past a short-lived series' ends (45 counted
  for 30 chats). Fixed with `created-timestamp-zero-ingestion` (ADR 0007, decision 12, tested on a
  counter born late: 0 counted before, 5 of 5 after) and `increase(… anchored)` for totals on the
  dashboard. This script reads raw counters, which were right both times.
- **Failovers, the breaker and fallbacks line up across signals.** 10 answers broke and were
  continued (Prometheus 10, logs 10, 20 ledger rows); the 10th failure opened the primary's breaker
  (minimum 10 calls); the other 20 chats skipped it and went straight to the backup.
- **mistral and llama3 can't be told apart on quality here; deepseek-coder is clearly worse.**
  32/40 and 31/40, with 95% intervals of 65–90% and 62–88%. llama3 is the cheaper and faster of the
  two (247 tokens a run against 269, so 14% less at one price; median 1.8 s against 2.3 s).
  deepseek-coder 6.7B, a coding model, got 17/40 (29–58%, clear of mistral's interval), used the most
  tokens, and gave the one output that still failed its checks after its repair. Telling mistral from
  llama3 would take a larger set and a paired test, ticket by ticket.
- **At one reference price, cost is a token count.** All three cost $0.05–0.07 per 1,000 runs at
  $0.15 / $0.60 per million tokens; on local models the real costs are time and memory, which the
  latency columns show.
- **Caveats.** One run at temperature 0. ticket-triage@3 was written against these 40 tickets on
  mistral (S5), so the set flatters mistral. Personal data was redacted before every model saw it.
