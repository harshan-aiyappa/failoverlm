# ADR 0007: OpenTelemetry by hand, the SLI decided in the gateway, cost per trace

- **Status:** Ready to accept (14 Dec 2026). Proposed 2026-12-09 and built this way in S7; amended
  at checkpoint 2 and in exercise 7 (both below). Exercise 7 is done: `docs/slo.md` holds the SLO,
  its error budget and alerts, and the burn-rate alerts are built and shown to fire on synthetic
  traffic (`test/alerts.test.ts`). Exercise 7 merged in PR #21 and was verified again on `main`;
  accepted on Harshan's approval.
- **Decides:** what the gateway traces and counts, how a request is judged good or bad, what a
  span or a metric may hold, and how telemetry leaves the process. The reasoning is in
  [`docs/learn/08-observability-and-evaluation.md`](../learn/08-observability-and-evaluation.md).

## Context

The gateway's job is to hide failures, so when it works nobody outside sees a provider break:
only its own signals do. Two things those signals must not do: grow with the number of tenants
(Lesson 8, cardinality), and carry what users wrote (ADR 0006, decision 10).

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **Gateway code uses only `@opentelemetry/api`.** The SDK is registered by scripts (`src/telemetry-sdk.ts`, when `OTEL_EXPORTER_OTLP_ENDPOINT` is set) and by tests (in-memory exporters). | Vendor-neutral, and without an SDK every call is a no-op: the 350 tests that predate S7 run unchanged. | Auto-instrumentation: every span is written by hand. |
| 2 | **Parents are passed explicitly** (`Traced`: a span and an outcome, through the request context), not through a context manager. | The tree is the same in tests and in production, and the same object carries each layer's outcome back up. | Library spans (pg, Valkey, fetch) don't nest under ours; database time isn't in the trace. |
| 3 | **One server span per chat or prompt request; a `failoverlm.prompt_run` span and a `failoverlm.checks` span per check for prompt runs; one client span per call sent upstream,** named `chat {model}` with the GenAI attributes (`gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.*`, `gen_ai.response.finish_reasons`) and ours (attempt number, probe, after-failover, continuation method, outcome, error type, time to first token). Skips (open circuit, rate-limit rest, budget), breaker changes and the request's summary are **events** on the parent. | A span is a call that took time and can fail; a skip sent nothing. Events don't overwrite: a prompt run's repair adds its own summary beside the first call's. | No guard span (key check, budget reserve: 0.2 ms in Lesson 5) or ledger span (written after the answer; failures logged). Health checks and unknown paths aren't traced. |
| 4 | **The gateway decides the SLI: good, bad or excluded,** on the root span (`failoverlm.sli`) and the requests counter. Good: the chat finished, or the prompt run's output passed its checks, first time or after the repair. Excluded: refusals the caller caused (bad body, no key, wrong route or tenant, its own rate, its own budget, bad variables) and callers that left after their answer had started (`client_closed`). Bad: everything else, every target rate-limited included, a key issued for a tenant the config has no budget for (`tenant_not_configured`, amended 11 Dec 2026), and a caller that left before any of its answer arrived (`abandoned`, amended 14 Dec 2026). Span status follows: OK, ERROR, or unset. | A 200 isn't a good request (Lesson 8): a stream can break after its 200. Counting the caller's own refusals as bad would page someone for a client bug. | The rules live in code (`sli()` in `src/telemetry.ts`), so changing what counts needs a release; `docs/slo.md` (exercise 7) is where they're argued. A finished chat with `content_filter` counts as good: the caller got a terminal finish. |
| 5 | **Metric labels come from config, never from callers:** route, provider, model, outcome, result, failover reason and method, flag, the kind of budget cap, prompt and version. **Never tenant, feature, key or request id.** | Series stay bounded by the config, not by traffic. Per-tenant and per-feature cost is SQL on the ledger. | No per-tenant dashboard panel; a tenant's view is a ledger query. |
| 6 | **`trace_id` on every ledger row and on the request's log line.** | A cost line or a log line leads straight to what happened. | — |
| 7 | **An attempt is counted once, when it ends, by how it ended** (`failoverlm.attempts`: ok, a failure code before the first token, or the break mid-stream), and a skipped target once. | Counting a call when it starts answering would file a mid-stream break, the failure this gateway exists for, as a success. | A call in progress isn't counted until it ends. |
| 8 | **Spans hold metadata only,** as logs do (ADR 0006, decision 10): no prompt, answer, variable, redaction mapping or key. The GenAI conventions' opt-in content attributes are not used. | Traces are copied and kept like logs. | A bad answer can't be read from its trace. |
| 9 | **Every trace kept by default; `OTEL_TRACES_SAMPLER_ARG` sets a ratio.** An incoming `traceparent` is not trusted, and none is sent to providers. | At this traffic keeping everything is free. Trusting the caller's sampled flag would let it force full sampling; a provider has no use for our trace ids. | At real traffic the right sampler is in a collector that sees whole traces (keep errors and slow requests, a share of the rest). Callers' traces don't join ours. |
| 10 | **OTLP/HTTP out, spans batched off the request path; export failures logged** (`telemetry_problem`). Histogram buckets set for model calls (50 ms to 120 s; token gaps 5 ms to 8 s). | A collector that's down costs spans, not request time. The default buckets stop at 10 s, shorter than a local model's answer. | Spans still in the batch when the process dies are lost. |
| 11 | **Locally: one `grafana/otel-lgtm` container behind a compose profile** (collector, Prometheus, Tempo, Loki, Grafana), on loopback, with the FailoverLM dashboard provisioned from `observability/dashboards/failoverlm.json`. | Open source (Prometheus and the collector Apache-2.0; Grafana, Tempo and Loki AGPL-3.0), nothing to pay, one command. | Not a production setup: one container, no persistence, Grafana's anonymous admin (loopback only). |
| 12 | **Prometheus runs with `created-timestamp-zero-ingestion`.** | Without it the first dashboard read 100% good when the truth was 149 of 150: an OpenTelemetry counter's first value is its first sample, and `increase()` can't see a jump from nothing, so an outcome that first happens late in a run (one failed check) counted 0. The flag writes a zero at each series' start time; tested before and after on a counter born late (0 → 5). | A Prometheus feature flag, not yet a default; another backend needs the same check. |

## Consequences

- `docker compose --profile observability up -d`, then `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 npm run gateway`;
  Grafana on http://127.0.0.1:3300.
- Gateway overhead stays measured black-box (`npm run measure:overhead`, NUMBERS.md), not as "request
  span minus attempt spans": a streamed attempt's span covers the whole stream, so the difference is
  the gateway's time plus the client's reading. The same script, run with the endpoint set, measures
  what telemetry itself costs.
- `npm run measure:telemetry` checks the chain on real traffic: every request's ledger rows, its
  trace in Tempo, the counts in Prometheus and the log lines.
- Burn-rate alerts are Prometheus rules in `observability/alerts/failoverlm-slo.rules.yml`, tested with
  promtool against synthetic traffic (`test/alerts.test.ts`). The local stack has no Alertmanager, so
  locally they are checked, not delivered.

## Checkpoint 2 (11 Dec 2026)

Decided after the walkthrough of S7 (Stop 15), and built:

1. **The root span ends once the response has closed and the handler has finished.** It used to
   end when the response closed, so when a caller left early the handler's summary event and
   last attributes went to an ended span (OpenTelemetry warned and dropped them). The duration is
   still the caller's: from the request to the response closing. Stop 15: 5 of 5 callers who
   gave up have their summary event on the span.
2. **A key whose tenant has no budget in config is bad,** not excluded (decision 4, amended above):
   the operator issued it, so it's theirs to fix, and it should show in the SLI. At startup the
   gateway logs `keys_without_budget` with such tenants. Without keys, a tenant header naming an
   unknown tenant is still the caller's mistake (excluded).
3. **No new panels.** `failoverlm.request.duration` and `failoverlm.fallbacks` still have none;
   which panels and alerts follow from the SLO is exercise 7.

## Exercise 7 (14 Dec 2026)

Built in PR #21, argued in [`docs/slo.md`](../slo.md):

1. **A caller that leaves before any of its answer arrives is `abandoned`, and bad** (decision 4,
   amended above). Leaving after the answer started stays `client_closed`, excluded. The line is
   whether anything had reached the caller (`res.headersSent`: headers go out with the first answer
   text, or with the failover notice when the first model broke inside its first word, a narrow gap
   that stays `client_closed`), not a time limit. Stop 15 found the hole: five callers who gave up after 500 ms on a 3 s
   first token were all excluded, so the SLI read empty during what was, for them, an outage.
   Tested in `test/telemetry.test.ts`; the test fails on the old line (mutation-checked).
   Given up: a caller that cancels on purpose before its first token counts against the gateway.
2. **SLO: 99.5% of requests good over a rolling 30 days;** error budget 0.5%. Per request, not per
   minute. Free hosted targets and one machine make 99.9% a pager on every quota-heavy day.
3. **Three multi-window burn-rate alerts** (the SRE workbook's): 14.4× over 1 h and 5 min (page),
   6× over 6 h and 30 min (page), 1× over 3 days and 6 h (ticket), on five recording rules for the
   error ratio. No traffic, no ratio, no alert. Fallback rate and spend velocity are watched on
   panels, not alerted.
4. **Shown to fire, not just written:** promtool 3.16 (the Prometheus in `grafana/otel-lgtm:0.42.0`)
   runs six scenarios of synthetic traffic: 10% bad pages fast in 10 minutes and slow by 30; Stop 15's
   abandoned callers page, and the same outage counted the old way pages nobody; 4% bad pages slow,
   not fast; 1% gives a ticket, no page; 0.2% fires nothing. A fast threshold of 20× instead of 14.4×
   fails the test (mutation-checked).
5. **The first six panels** an on-call engineer reads are named in `docs/slo.md`, from the existing
   dashboard; no new panels.
