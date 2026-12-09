# 08 · Observability and evaluation

Observability answers "what is happening right now, and why?" Evaluation answers "is it good, and
did my change make it better or worse?" A gateway needs both, because its whole job is to hide
failures: if it works, users never notice an outage, so only the gateway's own signals do.

## What a "good request" is

HTTP 200 is the wrong signal (Lesson 1: 200s with empty answers). A request is **good** when:

- the stream ended with its terminal event and a finish reason that isn't an error;
- the output passed its checks (Lesson 6), with or without one repair;
- it finished inside the route's deadline.

**SLI** = good requests ÷ all requests. **SLO**, for example: 99.5% good over 30 days. The error
budget is the other 0.5%.

**Alert on the budget burning, not on individual errors.** The gateway exists to absorb provider
errors, so paging on each one is noise. Multi-window burn-rate alerts (from the Google SRE
workbook):

| Burn rate | Windows | Means | Action |
|---|---|---|---|
| 14.4× | 1 hour and 5 minutes | 2% of the month's budget gone in an hour | Page |
| 6× | 6 hours and 30 minutes | 5% gone in six hours | Page |
| 1× | 3 days and 6 hours | On track to use exactly the budget | Ticket |

Two more alerts that error rates miss:
- **Fallback rate.** It jumps from 2% to 30% while errors stay flat: users are fine, but cost and
  quality have quietly changed.
- **Spend velocity:** money per minute against the usual rate (Lesson 7, denial of wallet).

## Traces

One trace per request, one span per step, using OpenTelemetry's GenAI conventions where they exist:

```text
request  trace_id · tenant · route · prompt ticket-triage@1
 ├─ guard        auth, budget reserve (~0.2 ms, Lesson 5)
 ├─ attempt 1    openrouter/free-a · outcome=timeout · ttft=—
 ├─ attempt 2    ollama/mistral · outcome=ok · ttft=59 ms · in=174 out=31
 ├─ checks       schema ok · repair=no
 └─ ledger       2 rows · settle
```

- Span attributes: `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`,
  `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`,
  `gen_ai.response.finish_reasons`; plus our own: attempt number, error class, cost, failover method.
- **No prompt or answer text by default** (Lesson 7). The `trace_id` sits on every ledger row, so
  a cost line links to its trace.
- **Gateway overhead** (a `NUMBERS.md` target) = the request span minus the provider attempt spans.
  For streams, measure it twice: extra time to the first token, and extra delay per forwarded chunk.

## Metrics

| Metric | Labels | Why |
|---|---|---|
| Requests, good vs bad | route, outcome | The SLI |
| Attempts | target, error class | Which provider is hurting, and how |
| Time to first token, gap between tokens (histograms) | target | Lesson 2's timers come from these |
| Fallback rate | route | Hidden degradation |
| Circuit state changes | target | Lesson 3 |
| Budget denials | route | Lesson 5 |
| Repairs and their outcome | prompt version, model | Lesson 6 regressions show up here first |
| Suspicious inputs | route | Lesson 7 |
| Tokens and cost | target, route | Spend velocity |

**Cardinality:** each distinct label value is a separate time series. At 10,000 tenants, a
`tenant_id` label means 10,000× the series on every metric. Per-tenant cost belongs in the ledger
(SQL), not in metric labels.

## Evaluation: three layers

1. **Offline test sets** per task (Lesson 6), run on every prompt, model or route change.
2. **Reliability evaluation by fault injection:** the fake provider kills, stalls and truncates
   streams on purpose. This is how the reliability rows in `NUMBERS.md` get measured (failed
   requests when a provider dies, stall-detection time, double charges, clean-join rate).
3. **Online sampling:** 1–5% of live requests scored asynchronously, compared with human labels
   every month.

## Measured: how far 12 cases can take you

My Mac, 8 Dec 2026, the 12-ticket set from Lesson 6, prompt v1, schema-constrained:

| Model | Right | 95% interval | Tokens per ticket | p50 time |
|---|---|---|---|---|
| mistral 7B | 11/12 (92%) | 65%–99% | 174 | 1.8 s |
| deepseek-coder 6.7B | 5/12 (42%) | 19%–68% | 193 | 2.1 s |

- **A big gap shows even on 12 cases.** Same cost and speed, half the accuracy: deepseek-coder is a
  *dominated* option for this task (a code model is the wrong tool). Finding dominated options is
  what the cost-versus-quality chart is for.
- **A small gap doesn't.** Lesson 6's v1 (11/12) against v3b (10/12) falls entirely inside the noise.
- **How many cases:** the 95% interval is roughly ±1.96 × √(p(1 − p) / n). At about 90% accuracy,
  ±5 points needs ~140 cases and ±3 points ~380.
- **Compare versions on the same cases** and count only the cases where they disagree (McNemar's
  test). Shared easy cases tell you nothing about which version is better.

**The cost-versus-quality chart:** x = shadow cost per *correct* answer (ledger cost ÷ accuracy),
y = accuracy with its interval. Drop dominated models. A route uses the cheapest model whose
interval's *lower* bound clears the task's quality bar.

## Measured: an LLM judge's position bias

mistral as a judge, asked which of two summaries describes a ticket better, with every pair shown
in both orders:

| Pairs | Same verdict both ways | Flipped with the order |
|---|---|---|
| 5 clear pairs (one summary obviously better) | **5 / 5**, all right | 0 |
| 3 near-ties (both summaries fine) | 1 | **2**, both times picking whichever came first |

The judge is reliable where you don't need it and biased exactly where you do: comparing two decent
versions. Rules for using one:

- **Ask both orders;** a flip counts as a tie.
- **Score against a rubric or a reference answer** rather than asking "which is better?"
- **Use a different model family as judge** from the one being judged (models favour their own style).
- **Calibrate on ~50 human labels** before trusting it, and keep tracking agreement.
- **Never gate a release on the judge alone** in v1; it informs, test sets and people decide.

## Questions I should be able to answer

1. Why is the HTTP 200 rate the wrong SLI for a gateway? Define a good request.
2. 11/12 against 5/12 is a real difference on 12 cases; 11/12 against 10/12 isn't. Why? How many
   cases for ±5 points at ~90% accuracy?
3. The judge flipped on 2 of 3 near-ties and on none of 5 clear pairs. How do you use a judge, given that?
4. Why shouldn't `tenant_id` be a metric label at 10,000 tenants, and where does per-tenant cost live?
5. Fallback rate goes from 2% to 30% while the error rate stays flat. Page or not, and why does it matter?

## Exercise (mine to write)

`docs/slo.md` for FailoverLM, as a design document rather than code: the SLI definition, the SLO
target and why, the error budget, the burn-rate alerts, and the six panels of the first dashboard,
each with the question it answers.

**Where it lives now (9 Dec 2026):** `docs/slo.md` has only its headings: it's this exercise, and
`test/slo-doc.test.ts` checks its shape (marked `todo` until it's written). The rest of this note
is built. Spans and metrics in `src/telemetry.ts` (the SLI's good / bad / excluded
rules are `sli()` there), threaded through `src/api/server.ts`, `src/prompts/runner.ts`,
`src/chat-handler.ts` and `src/money/money.ts`; the SDK in `src/telemetry-sdk.ts`, on when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set; the local stack is `docker compose --profile observability up -d`,
with the dashboard in `observability/dashboards/failoverlm.json` (Grafana on http://127.0.0.1:3300).
`npm run measure:telemetry` sends 152 requests and checks them in the ledger, Tempo, Prometheus and
the logs; ADR 0007 records the decisions. Two places the build differs from the sketch above: the
guard and the ledger aren't spans (sub-millisecond, and the ledger write comes after the answer),
and gateway overhead stays measured black-box, because a streamed attempt's span covers the
client's reading too. The six panels the exercise asks for are yours to choose: the provisioned
dashboard has more than six, and choosing which ones answer a question is the exercise.
