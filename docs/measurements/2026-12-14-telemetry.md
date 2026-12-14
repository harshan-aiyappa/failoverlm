# Telemetry on real traffic, and cost against quality, 2026-12-14

Run `s7-mxn3npq5`: `npm run measure:telemetry`. The gateway as its own process (scripts/gateway.ts), with OpenTelemetry on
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
| … with the spans expected (request, attempt; prompt run and checks for prompt runs) | 209 of 210 (missing: bf91f7b9: POST /v1/chat/completions) |
| Spans per trace | median 4, most 6 |
| Requests counted by Prometheus (failoverlm_requests_total, this run) | 211 of 212 sent: 180 prompt runs, 31 chats |
| Failovers: Prometheus / logs | 10 / 10 |
| Fallbacks (answered by the route's second target from the start) | 20 |
| Breaker changes | closed → open: 1 |
| Prompt runs repaired (Prometheus) | 1 |
| Request log lines with a trace id | 212 of 212 |
| Log lines with ticket text in them | 0 of 1080 |

Requests by outcome, as Prometheus counted them:

| Kind | Outcome | SLI | Requests |
|---|---|---|---:|
| prompt | ok | good | 177 |
| chat | ok | good | 29 |
| prompt | output_truncated | bad | 2 |
| prompt | repaired | good | 1 |
| chat | unauthorized | excluded | 1 |
| chat | invalid_request | excluded | 1 |

## Cost against quality

![ticket-triage@3: right answers against cost on three local models](2026-12-14-cost-quality.svg)

| Model | All three right | 95% interval | OK first time | Repaired | Failed | Tokens a run | Cost per 1,000 runs | Median | p95 |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| mistral | 45/60 | 63–84% | 60 | 0 | 0 | 274 | $0.0623 | 2.4 s | 2.9 s |
| llama3 | 46/60 | 65–86% | 60 | 0 | 0 | 250 | $0.0533 | 1.9 s | 2.3 s |
| deepseek-coder:6.7b | 26/60 | 32–56% | 57 | 1 | 2 | 309 | $0.0713 | 2.2 s | 5.3 s |

Cost is the shadow price (shadow-0.15-0.60) on each model's measured tokens: one price for all three, so the
differences are token differences (prompt length in each model's tokenizer, answer length, repairs), not price differences.
Personal data in the tickets was redacted before the models saw it (the route default since S6).
