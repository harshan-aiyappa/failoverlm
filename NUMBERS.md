# NUMBERS

Targets are set **before** the code and measured as it lands. A target only moves with a dated
note saying why. Empty cells are honest: nothing is measured yet.

Targets marked *proposed* are confirmed when the measurement method is written down.

## Reliability

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Failed requests when a provider dies before the first token | 0 | **0 of 2,700** | 2026-12-08 | `npm run measure:failover -- --requests 300`: a two-target route whose first target fails every call in one of 9 ways (503, 500, reset, error event, stream ends, empty answer, no text within the 300 ms first-token limit, unreachable, 429), 300 requests each, one at a time, against the fake provider. Breaker cool-down shortened to 500 ms so probes happen in the run |
| Failed requests when a provider dies mid-stream | 0 | **0 of 2,400** | 2026-12-09 | `npm run measure:midstream -- --requests 300`: the primary streams the answer and breaks after 1–9 tokens (cycling) in one of 4 ways (error event, stream ends, connection reset, stall past a 300 ms gap limit), continued by prefill or by instruction: 8 rows × 300 requests, one at a time, against the fake provider. The backup is a fake that continues from the partial answer it's sent, so a request only passes if the client gets exactly the full answer, a clean end and one `failover` chunk. 272 of the 2,400 broke before a whole word reached the client and became unseen restarts. Breakers set never to trip, so every request goes through a failover |
| Requests charged twice after a mid-stream failover | 0 | — | — | Cost record vs provider usage, per request ID |
| Time to detect a stalled stream | ≤ 8 s (*proposed*) | **8.0 s** (8,000–8,004 ms over 10 stalls: the 8 s token-gap limit + ≤ 4 ms) | 2026-12-09 | Same script, `--stalls 10`, default 8 s token-gap limit: time from the last text the gateway received to giving up on the stream (the failover line's `silentMs`). Detection is the configured limit plus timer delay by construction, so the proposed target needs restating (see Changes to targets) |
| Requests sent to a provider while its circuit is open | 0 | **0** (calls to the dead target: 10 to trip its breaker, then 1 per probe) | 2026-12-08 | Same run: each upstream call checks its target's breaker as it leaves; the fake provider's request log agrees with the count |
| Clean joins when continuing on a prefill-capable model | ≥ 95% (*proposed*) | **51 / 54 (94%)** by prefill without the join cleaner (mistral 16/18, llama3 18/18, deepseek-coder 6.7B 17/18); by instruction 15 / 54 (28%). With the cleaner (exercise 3): not measured yet. Spot check: not done yet | 2026-12-09 | `npm run measure:joins`: 6 prompts, each answer recorded from mistral (temperature 0) and cut at 25/50/75% through the real gateway; three local models continue it through Ollama by prefill and by instruction. Joins judged by `scripts/joins/join-rules.ts` (lost or doubled space, stray list marker, repeated word, preface, restarted sentence, empty); every join listed in [`docs/measurements/2026-12-09-joins.md`](docs/measurements/2026-12-09-joins.md). 54 joins per method is direction, not proof |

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
| Latency the gateway adds, p50 / p95 | ≤ 15 ms / ≤ 40 ms | First token +7.1 / +9.1 ms; whole answer +0.9 / +5.8 ms (noise floor at p95: 1.2 / 3.1 ms). S1 was +1.8 / +3.7 ms first token: since S3 the unfinished last word is held back, which costs one token gap (5 ms on the fake; about 45–50 ms on mistral locally) | 2026-12-09 | `npm run measure:overhead`: 200 pairs after 20 warm-up, each pair one request straight to the fake provider and one through the gateway (its own process), alternating order; worst of two runs. One request at a time, loopback, Apple M4, Node 24.14.1. `--self-check` gives the noise floor. Under load: S7 |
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

- **2026-12-09 (S3), open, to decide at checkpoint 1:** "time to detect a stalled stream ≤ 8 s" can't
  be met exactly with the default 8 s token-gap limit: detection is the limit plus a few ms of timer
  delay (measured 8,000–8,004 ms). Either restate the target as "the token-gap limit + ≤ 50 ms" (the
  limit is per provider, in config), or lower the default limit below 8 s. Not changed yet.

- **2026-12-09 (S3):** the first-token overhead now includes the hold-back of the unfinished word
  (ADR 0003), one token gap on every answer. On the fake that's 5 ms; on a real model it's its own
  token gap, which the black-box method can't separate from the gateway's own cost. Still within target.
