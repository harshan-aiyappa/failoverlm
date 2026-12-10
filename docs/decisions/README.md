# Decisions

One record per decision that shaped the build. Each is **Proposed** until it has been built, measured
and defended, and is then **Accepted** or changed. Seven of the eight close at the two checkpoints in
[`docs/learn/09-build-plan.md`](../learn/09-build-plan.md): after S3 (0002, 0003) and after S8 (the rest).

## Where each one stands (10 Dec 2026)

| ADR | Decision | Status | What the build measured | Still open before it's accepted |
|---|---|---|---|---|
| [0001](0001-language-and-runtime.md) | TypeScript on Node 24, a library plus a thin service | Accepted | Overhead within target one at a time and under load, up to about 950 streamed requests a second through one process (S8) | — |
| [0002](0002-breaker-state-in-process.md) | Breaker state in each process | Accepted, 10 Dec 2026 (checkpoint 1) | 0 calls to an open circuit; 0 of 2,700 failed when the primary died before the first token | — (accepted knowing each process learns a dead target on its own: up to 10 calls per process; option C if instances grow past a handful) |
| [0003](0003-mid-stream-continuation.md) | Continuing a broken answer on another model | Proposed, ready to accept (10 Dec 2026) | 0 of 2,400 failed mid-stream; clean joins with the cleaner: 52 of 54 by prefill, 43 of 54 by instruction (without: 51, 15); stall detected at the limit + 2 ms | Your acceptance. Exercise 3 is in and measured. Settled at checkpoint 1: hold back only when someone could continue, the cleaner decides as soon as it can, prompt runs restart, the streamed error names its cause, the stall target is the limit + ≤ 50 ms |
| [0004](0004-money.md) | Ledger in Postgres, budgets in Valkey | Proposed, checkpoint 2 | 0 charged twice; 0 started past a cap; $0 overspend in four bursts; the cap held at 10× volume | Exercise 4 (crash-safe holds in Lua): 32% of a cap stuck after crashes with the placeholder. Whether a thinking model's hold covers its thinking (ADR 0008, decision 7) |
| [0005](0005-prompts-and-checks.md) | Prompts as locked files, output checked first | Proposed, checkpoint 2 | 3 task types through one endpoint; 2 of 240 outputs broke their rules with the placeholder checks | Exercise 5 (the check pipeline) and the count after it; which pins move (sentiment v2: +8 / −2, p = 0.11, not proof at 40 tickets) |
| [0006](0006-security.md) | Authority from config and keys, redaction, logs without content | Proposed, checkpoint 2 | 0 of 20 adversarial inputs changed a decision; 0 of 19 planted values reached a provider; 0 log lines with content | Exercise 6 (10 more adversarial cases, to the target of 30); names and street addresses still go through |
| [0007](0007-observability.md) | OpenTelemetry by hand, the SLI in the gateway | Proposed, checkpoint 2 | 150 of 150 requests from cost row to trace; 152 of 152 counted; telemetry costs about 0.3 ms | Exercise 7 (`docs/slo.md`): the SLO, its error budget, and the alerts that follow from it |
| [0008](0008-provider-dialects.md) | Provider dialects behind one seam; Gemini as the second | Proposed, checkpoint 2 | Against the fake only: every break mode fails over in both directions across dialects | The first real Gemini call (needs a free `GEMINI_API_KEY`): a recorded fixture, and the five unknowns in its Consequences |

Accepting a record means changing its status line to "Accepted, <date>" with one sentence on what
decided it. Changing one means a new record that supersedes it, not an edit that hides the old reasoning.
