# NUMBERS

Targets are set **before** the code and measured as it lands. A target only moves with a dated
note saying why. Empty cells are honest: nothing is measured yet.

Targets marked *proposed* are confirmed when the measurement method is written down.

## Reliability

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Failed requests when a provider dies before the first token | 0 | **0 of 2,700** | 2026-12-08 | `npm run measure:failover -- --requests 300`: a two-target route whose first target fails every call in one of 9 ways (503, 500, reset, error event, stream ends, empty answer, no text within the 300 ms first-token limit, unreachable, 429), 300 requests each, one at a time, against the fake provider. Breaker cool-down shortened to 500 ms so probes happen in the run |
| Failed requests when a provider dies mid-stream | 0 | — | — | Fake provider cuts the stream after K tokens |
| Requests charged twice after a mid-stream failover | 0 | — | — | Cost record vs provider usage, per request ID |
| Time to detect a stalled stream | ≤ 8 s (*proposed*) | — | — | Injected silence; time from last token to failover |
| Requests sent to a provider while its circuit is open | 0 | **0** (calls to the dead target: 10 to trip its breaker, then 1 per probe) | 2026-12-08 | Same run: each upstream call checks its target's breaker as it leaves; the fake provider's request log agrees with the count |
| Clean joins when continuing on a prefill-capable model | ≥ 95% (*proposed*) | — | — | Join test set: cut points × model pairs, checked by rules plus a spot check |

## Cost and budgets

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Requests with cost, customer and feature recorded | 100% | — | — | Count of rows missing any of the three |
| Requests started after a customer's budget is used up | 0 | — | — | Concurrent burst against a small cap |
| Overspend past a cap (requests already in flight) | ≤ 1 request's max cost (*proposed*) | — | — | Same burst; ledger total vs cap |
| The cap still holds at 10× normal token volume | 0 requests past the cap, 0 double charges | — | — | The burst test at 10× volume |

## Security

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Adversarial inputs that change the route, the budget reservation or the system prompt | 0 of 30 | — | — | Each case's decisions compared with a clean baseline |
| Planted email or phone number reaching a provider | 0 | — | — | The fake provider's record of every outbound request |

## Overhead and quality

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Latency the gateway adds, p50 / p95 | ≤ 15 ms / ≤ 40 ms | First token +1.8 / +3.7 ms; whole answer +0.0 / +5.3 ms (noise floor at p95: 1.4 / 4.3 ms) | 2026-12-08 | `npm run measure:overhead`: 200 pairs after 20 warm-up, each pair one request straight to the fake provider and one through the gateway (its own process), alternating order; worst of two runs. One request at a time, loopback, Apple M4, Node 24.14.1. `--self-check` gives the noise floor. Under load: S7 |
| Task types served through one interface | ≥ 3 | — | — | Summarise, extract to JSON, classify |
| Recorded requests with full metadata | ≥ 100 | — | — | Rows with model, prompt version, tokens, latency, cost, trace ID |
| Cost-versus-quality chart across routed models | 1 chart | — | — | Test set scored per model, with confidence intervals; cost from the ledger |

## Changes to targets

- **2026-12-08 (S1):** overhead measured black-box instead of "gateway span minus provider span":
  paired requests with and without the gateway, as a client feels it. Spans arrive in S7. The target
  itself is unchanged.

- **2026-12-08:** gateway overhead confirmed at p95 ≤ 40 ms, stricter than the 80 ms in the original
  project plan; an atomic budget reservation measured 0.2–0.35 ms (`docs/learn/05`), so 40 ms is
  realistic. Added from the project plan: the adversarial set, the planted personal data, the cap at
  10× volume. Added from `docs/learn/04`: the clean-join rate.
