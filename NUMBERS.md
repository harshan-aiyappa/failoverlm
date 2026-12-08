# NUMBERS

Targets are set **before** the code and measured as it lands. A target only moves with a dated
note saying why. Empty cells are honest: nothing is measured yet.

Targets marked *proposed* are confirmed when the measurement method is written down.

## Reliability

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Failed requests when a provider dies before the first token | 0 | — | — | Fault injector kills the primary on N requests |
| Failed requests when a provider dies mid-stream | 0 | — | — | Fault injector cuts the stream after K tokens |
| Requests charged twice after a mid-stream failover | 0 | — | — | Cost record vs provider usage, per request ID |
| Time to detect a stalled stream | ≤ 8 s (*proposed*) | — | — | Injected silence; time from last token to failover |
| Requests sent to a provider while its circuit is open | 0 | — | — | Breaker state vs outbound call log |

## Cost and budgets

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Requests with cost, customer and feature recorded | 100% | — | — | Count of rows missing any of the three |
| Requests started after a customer's budget is used up | 0 | — | — | Concurrent burst against a small cap |
| Overspend past a cap (requests already in flight) | ≤ 1 request's max cost (*proposed*) | — | — | Same burst; ledger total vs cap |

## Overhead and quality

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Latency the gateway adds, p50 / p95 | ≤ 15 ms / ≤ 40 ms (*proposed*) | — | — | Gateway span minus provider span |
| Task types served through one interface | ≥ 3 | — | — | Summarise, extract to JSON, classify |
| Recorded requests with full metadata | ≥ 100 | — | — | Rows with model, prompt version, tokens, latency, cost, trace ID |
| Cost-versus-quality chart across routed models | 1 chart | — | — | Golden set scored per model, cost from the ledger |
