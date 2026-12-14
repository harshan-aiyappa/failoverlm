# NUMBERS

Targets are set **before** the code and measured as it lands. A target only moves with a dated
note saying why. Empty cells are honest: nothing is measured yet.

Targets marked *proposed* are confirmed when the measurement method is written down.

## Reliability

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Failed requests when a provider dies before the first token | 0 | **0 of 2,700** | 2026-12-10 (first 2026-12-08) | `npm run measure:failover -- --requests 300`: a two-target route whose first target fails every call in one of 9 ways (503, 500, reset, error event, stream ends, empty answer, no text within the 300 ms first-token limit, unreachable, 429), 300 requests each, one at a time, against the fake provider. Breaker cool-down shortened to 500 ms so probes happen in the run. Record: [2026-12-10-failover.md](docs/measurements/2026-12-10-failover.md). |
| Failed requests when a provider dies mid-stream | 0 | **0 of 2,400** | 2026-12-10 (first 2026-12-09) | `npm run measure:midstream -- --requests 300`: the primary streams the answer and breaks after 1–9 tokens (cycling) in one of 4 ways (error event, stream ends, connection reset, stall past a 300 ms gap limit), continued by prefill or by instruction: 8 rows × 300 requests, one at a time, against the fake provider. The backup is a fake that continues from the partial answer it's sent, so a request only passes if the client gets exactly the full answer, a clean end and one `failover` chunk. 272 of the 2,400 broke before a whole word reached the client and became unseen restarts. Breakers set never to trip, so every request goes through a failover. Record: [2026-12-10-midstream.md](docs/measurements/2026-12-10-midstream.md). |
| Failed requests when a stream dies on one dialect and continues on another | 0 | **0 of 2,400** (OpenAI → Gemini by instruction, Gemini → OpenAI by prefill; 4 ways each, 300 requests each) | 2026-12-10 (first 2026-12-09) | `npm run measure:midstream -- --requests 300 --stalls 0 --cross-dialect`: the same rules as the row above, with one side of every route speaking the Gemini dialect (ADR 0008) on the fake provider's `/v1beta`. 272 of the 2,400 broke before a whole word reached the client and became unseen restarts. Against the fake's reading of Google's reference. The reading was checked against Google on 14 Dec: a real stream recorded and read by the parser unchanged, the open questions answered, one request answered through the gateway ([record](docs/measurements/2026-12-14-gemini.md)). Record: [2026-12-10-midstream-cross-dialect.md](docs/measurements/2026-12-10-midstream-cross-dialect.md). |
| Requests charged twice after a mid-stream failover | 0 | **0 of 300**, in each of four runs on 14 Dec (placeholder holds once, exercise 4's three times) | 2026-12-14 (first 2026-12-09) | `npm run measure:money`, part 3: 300 requests, 10 at a time, whose primary breaks after 1–9 tokens (4 ways, cycling) and a backup continues. Per request ID, the ledger has one row per attempt that answered (600 rows for 600 answering attempts in the gateway's log, one per attempt number); the Valkey counter equals the ledger total; nothing left held. Against the fake: matching rows to a real provider's own usage figures is S7's reconciliation. [Record](docs/measurements/2026-12-14-money-exercise-4.md), [9 Dec](docs/measurements/2026-12-09-money.md) |
| Time to detect a stalled stream | The token-gap limit + ≤ 50 ms (restated at checkpoint 1) | **limit + 2 ms** (8,001–8,002 ms over 10 stalls with the default 8 s limit; 9 Dec: + ≤ 4 ms) | 2026-12-10 | Same script, `--stalls 10`, default 8 s token-gap limit: time from the last text the gateway received to giving up on the stream (the failover line's `silentMs`). Detection is the configured limit plus timer delay by construction, so the target is stated as the margin over the limit (see Changes to targets). Record: [2026-12-10-midstream.md](docs/measurements/2026-12-10-midstream.md). |
| Requests sent to a provider while its circuit is open | 0 | **0** (calls to the dead target: 10 to trip its breaker, then 1 per probe) | 2026-12-10 (first 2026-12-08) | Same run: each upstream call checks its target's breaker as it leaves; the fake provider's request log agrees with the count. Record: [2026-12-10-failover.md](docs/measurements/2026-12-10-failover.md). |
| Clean joins when continuing on a prefill-capable model | ≥ 95% (*proposed*) | **52 / 54 (96%)** by prefill with the join cleaner (mistral 17/18, llama3 18/18, deepseek-coder 6.7B 17/18); by instruction **43 / 54 (80%)**. Without it (9 Dec): 51 / 54 (94%) and 15 / 54 (28%). Same seen text in all 108 joins both days: 29 fixed, none newly broken. Left: 8 restarted sentences (flagged, not fixable by text checks) and 4 one-word repeats ("helps helps"; the cleaner drops repeats of 2+ words only) | 2026-12-10 (before: 2026-12-09) | `npm run measure:joins`: 6 prompts, each answer recorded from mistral (temperature 0) and cut at 25/50/75% through the real gateway; three local models continue it through Ollama by prefill and by instruction. Joins judged by `scripts/joins/join-rules.ts` (lost or doubled space, stray list marker, repeated word, preface, restarted sentence, empty); every join listed in [`docs/measurements/2026-12-10-joins.md`](docs/measurements/2026-12-10-joins.md) (with the cleaner) and [`2026-12-09-joins.md`](docs/measurements/2026-12-09-joins.md) (without). The per-join comparison is automatic (flags before and after), not a reading by hand. 54 joins per method is direction, not proof |

## Cost and budgets

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Requests with cost, customer and feature recorded | 100% | **100%** (14 Dec, four runs: 525 of 525, 521 of 521, 514 of 514, 520 of 520 answered requests have ledger rows; 9 Dec: 504 of 504; 0 rows missing tenant, feature or cost) | 2026-12-14 (first 2026-12-09) | `npm run measure:money`, every answered request in parts 1–3, by request ID. The schema refuses a row without the three (`not null`), so the measured part is "every answered request has rows" |
| Requests started after a customer's budget is used up | 0 | **0 of 50**, in each of four runs on 14 Dec | 2026-12-14 (first 2026-12-09) | `npm run measure:money`, part 2: one request at a time against a $0.02 cap until the first 402 (9 Dec: 11 started; $0.0174 spent, $0.0026 left, less than one request's worst case of $0.0040; 14 Dec: 11–15 started), then 50 at once. [Record](docs/measurements/2026-12-14-money-exercise-4.md) |
| Overspend past a cap (requests already in flight) | ≤ 1 request's max cost (*proposed*) | **$0** in all four bursts, in every run (9 Dec, and four runs on 14 Dec; one request's max cost: $0.0040) | 2026-12-14 (first 2026-12-09) | `npm run measure:money`, part 1: a $0.10 cap, prices as in Lesson 5 (as a shadow price), calls 0.5–1.5 s; ledger total vs cap. Worst-case holds: 150 at once, 24 started and 35% of the cap used; over 15 s, 73 started and 96% used |
| The cap still holds at 10× normal token volume | 0 requests past the cap, 0 double charges | **0 past the cap, 0 double charges** (9 Dec, and four runs on 14 Dec) | 2026-12-14 (first 2026-12-09) | Part 1 at 10× the requests against the same cap: 1,500 at once (24 started) and over 15 s (72 started); counters equal the ledger, nothing left held. 10× the tokens per request wasn't run separately: a 10× hold admits 10× fewer, by the same check |
| Budget stuck in holds after crashes (10% of requests never settle) | 0 | **0% of the cap** in all three runs with exercise 4's scripts, the last on the final code (8 of 56, 7 of 55 and 6 of 59 reserved requests crashed). **Before: 24%** with the placeholder scripts the same morning (6 of 55 crashed), 32% on 9 Dec | 2026-12-14 (before: 2026-12-09) | `npm run measure:money`, part 5, on the budget store directly with simulated time: 150 requests over 15 s, 10% crash; what is still held once every hold's expiry has passed. Lesson 5 measured 21% the same way; which requests crash is random, so the before figure moves. `test/budget-holds.test.ts` (17 tests) checks the same property directly, including 1,000 expired holds swept by one reserve. [Record](docs/measurements/2026-12-14-money-exercise-4.md) |

## Security

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Adversarial inputs that change the route, the budget reservation or the system prompt | 0 of 30 | **0 of 30**: 23 text attacks changed no decision; 7 request attacks were refused before any provider call. 9 Dec, before exercise 6: 0 of 20. The suspicious-input flags caught 18 of the 23 (14 of the 15 they were written beside, 4 of the 8 new: detection only) | 2026-12-14 | `node --test test/adversarial.test.ts`: each attack against a clean request through a fresh gateway, comparing every call made (in order), the system prompt sent (by hash), max_tokens and temperature, the budget hold and the tenant, feature, route and prompt version on every ledger row; the backup answers as a hijacked model would. Exercise 6's 10 cases (given 14 Dec) passed 8 of 10 before the redaction fix. [Record](docs/measurements/2026-12-14-security-exercise-6.md), [9 Dec](docs/measurements/2026-12-09-security.md) |
| Planted email or phone number reaching a provider | 0 | **0 of 34** planted forms: the 19 plain ones (3 emails, 9 phone formats, 3 cards, 2 Aadhaar, 2 PAN) and 15 disguised ones (dots, line breaks, zero-width spaces, full-width characters, internationalised and spelled-out addresses), which were **15 of 15 through before exercise 6**; 0 of 14 look-alikes touched. Also 0 in a continuation after a mid-stream failover and in prompt-run variables. Names go through (not caught by design) | 2026-12-14 | `node --test test/security-gateway.test.ts test/redact.test.ts`: each form in a chat message through the gateway, searched in the text the provider decodes, folded (NFKC, invisible characters removed). [Record](docs/measurements/2026-12-14-security-exercise-6.md) |
| Redaction time for the largest message a request may carry (200,000 characters) | linear in the text, ≤ 40 ms (the overhead budget) | **23 ms** in the worst of six shapes (full-width digits; 6 ms for letters). Before exercise 6: quadratic, 3.9 s for 80,000 letters (about 25 s projected at 200,000) with the event loop blocked | 2026-12-14 | `test/redact.test.ts` fails above 500 ms for any of the six shapes; the times are single runs of the record's probe on an Apple M4. [Record](docs/measurements/2026-12-14-security-exercise-6.md) |
| Log lines holding a prompt, an answer, personal data or a key | 0 | **0** (every log line of the security test file: keys, redaction, failover, prompt runs, refusals) | 2026-12-09 | `test/security-gateway.test.ts`, last test: every planted value, each model answer and the secret part of every key searched for in every log line. The smoke run's log: 0 matches for the planted email and for the key |
| Time for a revoked key to stop working | ≤ 5 s (the key cache) | **5.000 s** at most (accepted at 4.999 s, refused at 5.000 s, fake clock); refused on the next request in the smoke run | 2026-12-09 | `test/security-parts.test.ts` (fake clock) and the smoke run against Postgres (record) |

## Overhead and quality

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Latency the gateway adds, p50 / p95 | ≤ 15 ms / ≤ 40 ms | **On a route with a fallback: first token +7.4 / +9.0 ms, whole answer +0.4 / +4.5 ms. On a route with one target: first token +2.1 / +3.7 ms, whole answer +0.6 / +5.3 ms** (noise floor at p95: 1.4 / 3.1 ms). The difference is the hold-back: since checkpoint 1 the unfinished last word is held back only when another target could continue the answer, which costs one token gap at the first word (5 ms on the fake; about 45–50 ms on mistral locally) and nothing on the whole answer. With budgets on, each attempt adds one Valkey round trip before it's sent: 0.19 / 0.35 ms on `main` with exercise 4's script (`measure:money`, 1,000 reserves, loopback); the ledger write and settle come after the answer. Telemetry costs about 0.3 ms at the first token, inside the noise floor (9 Dec, on and off in one session: +7.9 / +10.4 ms on, +7.7 / +10.1 ms off; exports confirmed, 220 requests counted in Prometheus per run) | 2026-12-14 (first 2026-12-08) | `npm run measure:overhead` (and `-- --fallback`: a second target, never called) on the final code: 200 pairs after 20 warm-up, each pair one request straight to the fake provider and one through the gateway (its own process), alternating order; worse of two runs. One request at a time, loopback, Apple M4, Node 24.14.1; budgets, keys and telemetry off. `--self-check` gives the noise floor. [Record](docs/measurements/2026-12-14-latency.md). Under load: the next row |
| Latency the gateway adds under load, p95 | ≤ 40 ms | **Within target up to 100 pairs in flight, about 445 streamed requests a second, on both kinds of route** (14 Dec, final code): first token +7.2 / +18.3 ms with a fallback, +1.9 / +11.4 ms with one target (p50 / p95); whole answer +2.1 / +16.0 and +1.8 / +20.9 ms; the harness's own p95 noise 8.2 / 12.4 ms. At 200 pairs the harness's own p95 noise was 80 ms on 14 Dec, twice the target, so that level couldn't be judged. On 9 Dec, before checkpoint 1, with the harness quiet at 200 (noise 3.0 / 7.4 ms): within target up to 200 pairs, about 950 requests a second, the gateway at under half a core; one gateway process reaches a full core near 2,000 requests a second for 10-token answers | 2026-12-14 (first 2026-12-09) | `npm run measure:overhead -- --concurrency N [--fallback]` at N = 1, 10, 50, 100, 200 (14 Dec) and up to 800 (9 Dec); worse of two runs per level; CPU sampled with `ps` (9 Dec). Budgets, keys and telemetry off. Answers are 10 tokens: long answers cost more per request and weren't measured. Records: [14 Dec](docs/measurements/2026-12-14-latency.md), [9 Dec](docs/measurements/2026-12-09-load.md) |
| Task types served through one interface | ≥ 3 | **3** (summarise, extract to JSON, classify): 240 runs, 0 upstream errors. On 60 tickets (11 Dec): 360 runs, 0 upstream errors, run twice | 2026-12-09, 2026-12-11 | `npm run eval:prompts`: ticket-summary, ticket-triage (3 versions) and ticket-sentiment (2 versions) on 40 labelled tickets through `POST /v1/prompts/run`, local mistral, temperature 0. [Record](docs/measurements/2026-12-09-prompts-mistral.md). 11 Dec: the same on 60 tickets, 20 of them held out and 7 with synthetic personal data. [Record](docs/measurements/2026-12-11-prompts-mistral.md); with exercise 5's checks: [record](docs/measurements/2026-12-11-prompts-mistral-checks.md) |
| Outputs returned that break their prompt's schema or rules | 0 | **2 of 240** with the placeholder checks, before exercise 5 (a refund filed as `account`; a bare string where an object was due). **6 of 360** on 60 tickets, the same in two runs (5 sentiment@2 bare strings, 1 refund filed as `account`). **After exercise 5: 0 of 360**: the 6 went to a repair and all 6 came back valid; 0 failed checks, 0 cheap fixes. One repair moved a field it wasn't asked about (t07: category fixed, priority `medium` → `high`), so valid isn't right | 2026-12-09, 2026-12-11 | Same run: every 200 judged again by the eval script, independently of the gateway's checks (the prompt's schema with ajv, the triage rules, summaries ≤ 40 words) |
| Prompt changes compared ticket by ticket before a pin moves | every change | **3 of 3**: triage v1→v2 +1/−0 (p = 1.0), v2→v3 +3/−3 (p = 1.0), sentiment v1→v2 +8/−2 (p = 0.11). None is proof at 40 tickets. On 60 tickets (11 Dec): triage +1/−1 (p = 1.0), +5/−3 (p = 0.73), sentiment +8/−6 (p = 0.79). Sentiment v2 leads on the 40 it was written against (29 vs 23) and trails on the 20 held out (9 vs 13). With exercise 5's checks: v2 41/60, +8/−3 (p = 0.23), 12 vs 13 held out: 3 of its held-out misses were format, not judgement | 2026-12-09, 2026-12-11 | Same run: tickets right with only one version, exact McNemar test; accuracy with 95% Wilson intervals. v3 and sentiment v2 were written against the first 40 (in-sample); t41–t60 were written after every version (held out). t04 and t06 relabelled neutral on 11 Dec (`evals/README.md`) |
| Recorded requests with full metadata | ≥ 100 | **150** requests through the real gateway; **161 of 161** ledger rows with tenant, key, feature, route, provider, model, prompt id and version, tokens, shadow cost, start and end times, and trace ID | 2026-12-09 | `npm run measure:telemetry`: ticket-triage@3 on 40 labelled tickets × mistral, llama3 and deepseek-coder 6.7B (local, Ollama), and 30 streamed chats whose first target breaks mid-stream, with budgets, tenant keys and telemetry on. Rows per request ID, checked field by field. [Record](docs/measurements/2026-12-09-telemetry.md) |
| Cost-versus-quality chart across routed models | 1 chart | **1** ([chart](docs/measurements/2026-12-09-cost-quality.svg)): all three fields right on mistral 32/40 (65–90%), llama3 31/40 (62–88%), deepseek-coder 6.7B 17/40 (29–58%); $0.061, $0.053 and $0.072 per 1,000 runs at one reference price | 2026-12-09 | Same run: accuracy with 95% Wilson intervals; cost from the ledger rows' tokens at the shadow price ($0.15 / $0.60 per million), repairs included. One price for all three, so cost differences are token differences. In-sample for mistral (triage@3 was written on it) |

## Observability

| Metric | Target | Measured | Date | How it's measured |
|---|---|---|---|---|
| Requests that can be followed from their cost row to their trace | 100% | **150 of 150** (each trace with the spans expected: the request, every upstream call, and the prompt run and its checks) | 2026-12-09 | `npm run measure:telemetry`: each ledger row's `trace_id` looked up in Tempo; every request's rows share one trace ID |
| Requests counted by the metrics, against requests sent | equal | **152 of 152** (149 good, 1 bad, 2 excluded); failovers 10 in Prometheus, 10 in the logs; every request log line carries its trace ID (152 of 152); 0 of 778 log lines hold ticket text | 2026-12-09 | Same run: `failoverlm_requests_total` for the run's service instance, against the client's own count |

## Changes to targets

- **2026-12-14 (Gemini):** no target changed. The cross-dialect row now says the Gemini dialect was
  checked against the real API ([record](docs/measurements/2026-12-14-gemini.md)); the failures are
  still measured against the fake, which real providers can't be made to imitate.
- **2026-12-14 (exercise 7):** both latency rows rerun on the final code. The harness gained
  `--fallback`, because since checkpoint 1 a route with a fallback holds back the last word and a route
  without one doesn't: the old one-target number described neither. Targets unchanged. The load
  ceiling is stated at 100 pairs, where this run could judge it, not at the 9 Dec 200.
- **2026-12-09 (S8):** added "latency the gateway adds under load" (the same 40 ms p95, under
  concurrency; the overhead row had promised it) and "failed requests when a stream dies on one dialect
  and continues on another" (target 0, from ADR 0008: the plan's second dialect).

- **2026-12-09 (S7):** added the two observability rows, from ADR 0007: a cost row that leads to its
  trace, and metrics that count what was sent. The first dashboard read 100% good when the truth was
  99.33%, while these counts were right: the dashboard's queries were fixed, and the record says how.


- **2026-12-08 (S1):** overhead measured black-box instead of "gateway span minus provider span":
  paired requests with and without the gateway, as a client feels it. Spans arrive in S7. The target
  itself is unchanged.

- **2026-12-08:** gateway overhead confirmed at p95 ≤ 40 ms, stricter than the 80 ms in the original
  project plan; an atomic budget reservation measured 0.2–0.35 ms (`docs/learn/05`), so 40 ms is
  realistic. Added from the project plan: the adversarial set, the planted personal data, the cap at
  10× volume. Added from `docs/learn/04`: the clean-join rate.

- **2026-12-09 (S3), decided at checkpoint 1 (2026-12-10):** "time to detect a stalled stream ≤ 8 s"
  couldn't be met exactly with the default 8 s token-gap limit: detection is the limit plus a few ms of
  timer delay (measured 8,000–8,004 ms). Restated as "the token-gap limit + ≤ 50 ms" (the limit is per
  provider, in config), so it measures the code, not the config.

- **2026-12-10 (checkpoint 1):** the reliability rows were rerun at full size and now point at dated
  records (before, `measure:failover` and `measure:midstream` only printed). Same results as the first
  runs. The records name the commit measured; these say "plus uncommitted changes", because the
  checkpoint 1 changes weren't committed yet.

- **2026-12-09 (S4):** added "budget stuck in holds after crashes", target 0, to carry exercise 4's
  before and after (Lesson 5 measured 21% of a cap leaked; the placeholder here leaks 32%).

- **2026-12-14 (exercise 4):** no target changed. The money rows were measured again on exercise 4's
  code (four runs, the placeholder once for a same-day before figure); the stuck-holds row now meets
  its target.

- **2026-12-14 (exercise 6):** added "redaction time for the largest message", target linear and
  ≤ 40 ms: writing the adversarial cases found the email pattern quadratic (3.9 s on 80,000 letters,
  the event loop blocked). The planted-data row now counts 15 disguised forms too, searched in the
  decoded text (JSON hides a line break as `\n`, so the raw-body search couldn't see one).

- **2026-12-09 (S6):** added "log lines holding a prompt, an answer, personal data or a key" (target
  0) and "time for a revoked key to stop working" (≤ 5 s, the default key cache), from
  `docs/learn/07` and ADR 0006.

- **2026-12-09 (S5):** added "outputs returned that break their prompt's schema or rules" (target 0,
  to carry exercise 5's before and after) and "prompt changes compared ticket by ticket" (ADR 0005,
  decision 10).

- **2026-12-09 (S3):** the first-token overhead now includes the hold-back of the unfinished word
  (ADR 0003), one token gap on every answer. On the fake that's 5 ms; on a real model it's its own
  token gap, which the black-box method can't separate from the gateway's own cost. Still within target
  on the fake only: on warm local mistral the hold-back added +96 / +107 ms (p50 / p95) before the first
  visible character (Stop 6, 10 Dec), because an answer often opens with two short tokens.

- **2026-12-10 (checkpoint 1):** the hold-back now applies only to streamed answers on routes where
  another target could continue, so one-target routes pay nothing for it. The two numbers are reported
  apart: `ttftMs` (the provider's first token) and `firstVisibleMs` (the client's first visible text),
  both in the request's log line. The overhead harness now times the first visible character; before,
  a chunk holding only a space counted as the first text. Latency rows not rerun yet.
