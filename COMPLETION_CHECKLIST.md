# FailoverLM v1: completion checklist

**Official state on 22 Dec 2026: 48 of 49 requirements complete (98%),** counting only work that is merged
and verified on `main`. Every NUMBERS row was measured again on the release candidate (d134c8d): 25 of 26
met. The 26th, requests counted by the metrics, came to 211 of 212 there, which found a shutdown race. Its
fix (PR #27) is merged and measured on `main`: 212 of 212 counted, every span in 210 of 210 traces, on
7bf023e and again on 75ed6b7, so F22 and M6 are complete and 26 of 26 rows are met. Every row was measured
again on the code being released (fc352b6, 21 Dec), as the release gate asks: 26 of 26 met
([summary](docs/measurements/2026-12-21-release-numbers.md)). The release audit sent
two lines back to in progress, and both are complete again. F1 (one unauthenticated `GET //` stopped the
gateway; PR #28) was checked on `main` at 75ed6b7: all 10 such targets get a 400 and the gateway keeps
serving. D3 (the README) failed the same check: it still had numbers that weren't the final ones, a quick
start that fails without an OpenRouter key, and one untrue sentence
([record](docs/measurements/2026-12-14-main-75ed6b7.md)). PR #30 corrected it claim by claim, and the
result was checked on `main` at 61d37ba ([record](docs/measurements/2026-12-15-readme-check.md)). The
three fixes approved on 15 Dec are merged (PR #32, cbb9f63) and green in CI on `main`, 649 of 649 with
the stores required; none is a line below, so the count doesn't move. The fresh-clone check (R4) is complete:
on a fresh clone of e061168 (21 Dec) Ollama, OpenRouter, the fallback and Gemini all answered through the gateway.
Gemini answered on `gemini-flash-lite-latest`, while `gemini-flash-latest` answered none of 14 calls; R4 counts
on the lite model, and the example config names it (Harshan, 22 Dec). The release notes, the limitations, the final architecture and the test results (R7) are
merged (PR #39) and green on `main`. On release day (22 Dec) the history scan ran on the final history
(1720599) and came back clean (R3), `main` was tagged `v1.0.0` with a GitHub Release (R7), and the repo went
public (R5) ([record](docs/measurements/2026-12-22-release-day.md)). Left: 1 pending (R6, the ship post), parked by Harshan on 22 Dec 2026. v1 is COMPLETE only
when every line below is Complete and the release gate at the bottom has passed.

How a line is marked:

- **Complete**: built, tested, and, where a target exists, measured against it, with the evidence
  linked, and merged. Nothing is counted complete on code alone.
- **Awaiting merge**: verified on a branch (tests and measurements), waiting for Harshan's review,
  the merge and a rerun on `main`. Not counted as complete.
- **In progress**: built, but a test, a measurement or a verification is missing, or a known defect
  is open.
- **Pending**: not built or not done.
- **Not Verified**: can't be checked yet (the reason is given). Never counted as complete.

What v1 is: the catalogue's v1 build (one API over OpenRouter's free models, one more free hosted
API and Ollama, with a fake provider; routing, fallback, mid-stream failover, timeouts,
per-customer budgets, cost per request, prompt registry, a redaction hook, streaming), its "done
when" (an outage causes zero failed requests; cost per request and per customer visible; a budget
cap stops spend; the cost-versus-quality chart), slices S0 to S8 of
[`docs/learn/09-build-plan.md`](docs/learn/09-build-plan.md), every target in
[`NUMBERS.md`](NUMBERS.md), and the release steps. v1.1 (routing by difficulty, tools over MCP, an
operator console) is not part of it; it has its own section below, "v1.1".

Production-ready: **not claimed for any part.** v1 runs locally (`docker compose`) and has had no
production traffic (evidence level: Project). Breaker state and rate limits are per process; Postgres
row-level security isn't built; names and street addresses pass the redaction.

## By area

| Area | Complete | Awaiting merge | In progress | Pending | Official |
|---|---|---|---|---|---|
| Features | 25 of 25 | 0 | 0 | 0 | 100% |
| Measured against targets | 9 of 9 | 0 | 0 | 0 | 100% |
| Documentation | 8 of 8 | 0 | 0 | 0 | 100% |
| Release | 6 of 7 | 0 | 0 | 1 | 86% |
| **All** | **48 of 49** | **0** | **0** | **1** | **98%** |

## Features

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| F1 | OpenAI-compatible streaming endpoint | Complete | `openai-compatible`, `server`, `sse-*` tests; overhead in NUMBERS. **Open defect, found by the release audit (14 Dec):** an unauthenticated request whose target isn't a path (`GET //`, and nine others such as `//[` and `http://`) stops the gateway: the path was read with `new URL()`, which throws outside any handler (each of the 10 reproduced on d134c8d). The fix, PR #28 (dbe225d), answers 400 and keeps serving: 3 new tests and one telemetry case, which fail without it; 593 of 593 locally with the stores required and in CI. Merged 14 Dec (5bac1fa) and **verified on `main` at 75ed6b7** from a fresh worktree: each of the 10 targets, sent raw to a gateway started from it, got the 400 refusal, the process stayed up and `/health` answered 200 after each; a streamed chat afterwards got 200 and `[DONE]`; SIGTERM exit 0; the log has the 11 refusals (10 plus `POST //`) without the target and no error; the PR's tests 3 of 3 and 1 of 1; `npm run check` 596 of 596 with the stores required ([record](docs/measurements/2026-12-14-main-75ed6b7.md)) | — |
| F2 | Ollama adapter | Complete | Real local models in the join and eval runs; a recorded Ollama stream in `stream-contract` | — |
| F3 | OpenRouter adapter | Complete | One real OpenRouter stream recorded (checkpoint 1) in `stream-contract` | — |
| F4 | Gemini adapter (the second hosted dialect) | Complete | Checked against Google with a free AI Studio key, synthetic text: a real stream recorded (`test/fixtures/gemini-flash-stream.sse`) and read unchanged by the parser (the test fails if thinking isn't billed); ADR 0008's questions answered (usage on every event, `maxOutputTokens` bounds thinking, temperature 0–2, errors arrive as statuses); one request answered by Gemini through the gateway: Google's usage on its ledger row (14 in, 226 out, 209 thinking), two-span trace in Tempo. The example config gives Gemini a 60 s first-token limit (Harshan, 14 Dec; defaults unchanged) and Gemini answers its `gemini-free` route. [record](docs/measurements/2026-12-14-gemini.md). Cross-dialect failover 0 of 2,400 against the fake. Merged in PR #23 (ff80d6d) and verified on `main`: the recording byte for byte, the adapter's code unchanged (its header comment only), the defaults still 10 s and 60 s; rechecked live, two requests failed over to mistral at Gemini's 60 s limit, inside the 120 s deadline | — |
| F5 | Fake provider that fails on command, both dialects | Complete | `fake-provider.test.ts`; every reliability number runs through it | — |
| F6 | Routes from config, fallback chain | Complete | `chain`, `routing` tests; 0 of 2,700 failed | — |
| F7 | First-token, token-gap and total timers; retries; error classes | Complete | `failover`, `chain` tests; stall detected at the limit + 2 ms | — |
| F8 | Circuit breaker | Complete | `circuit-breaker.test.ts`; 0 calls to an open circuit | — |
| F9 | Mid-stream failover without charging twice | Complete | `continuation`, `money-gateway` tests; 0 of 2,400 failed, 0 of 300 charged twice | — |
| F10 | Join cleaner (exercise 3) | Complete | `join-cleaner`, `join-rules` tests; 52 of 54 clean by prefill (96%, target 95%) | — |
| F11 | Honest error when every target fails, with Retry-After | Complete | `failover`, `server` tests (checkpoint 1, PR #14) | — |
| F12 | Postgres ledger, every request attributed | Complete | `ledger.test.ts`; 504 of 504 rows with customer, feature and cost | — |
| F13 | Budgets checked before spending, 402 when spent | Complete | `money`, `money-gateway` tests; 0 of 50 after the cap, $0 over it | — |
| F14 | Crash-safe expiring holds (exercise 4) | Complete | `reserve.lua`, `settle.lua` (given 14 Dec, PR #20); `budget-holds.test.ts` 17 of 17 on `main` (10 were to-do; a deliberately broken script fails it); budget stuck after crashes 24% → 0% in three runs on the branch and once more on `main` (0.19 / 0.35 ms per reserve); [record](docs/measurements/2026-12-14-money-exercise-4.md) | ADR 0004 approval (D5) |
| F15 | Rebuild today's budgets from the ledger | Complete | `money-rebuild.test.ts`: 6 tests on real Valkey and Postgres run the rebuild itself, 6 of 6 on `main`; the double count is closed (`rebuild.lua` marks what it counts; 3 tests fail without the marks); the real command checked with `--dry-run`. Left by design: a settle between the read and the write drops out of `spent`, and a second run restores it | — |
| F16 | Prompt registry: versions, lock, pins, canary, retirement | Complete | `prompts.test.ts`; CI checks the lock only grows | — |
| F17 | Output checks with one repair (exercise 5) | Complete | `output-checks`, `prompt-runner` tests; 0 of 360 invalid outputs returned | — |
| F18 | Tenant keys: hashed, scoped, rate-limited, revocable | Complete | `keys-store`, `security-gateway` tests; revoked within 5.000 s | — |
| F19 | Redaction of personal data before any provider | Complete | `redact`, `security-gateway`, `adversarial` tests; 0 of 34 forms reach a provider; 23 ms worst case on 200,000 characters | — |
| F20 | Egress allowlist | Complete | `security-parts`, `security-gateway` tests | — |
| F21 | Logs and traces without content | Complete | Last test in `security-gateway`: 0 log lines with content | — |
| F22 | OpenTelemetry traces and metrics, the SLI in the gateway | Complete | `telemetry.test.ts`, `server-shutdown.test.ts`; 9 Dec: 150 of 150 cost rows to their trace, 152 of 152 counted. Release candidate, 14 Dec: 210 of 210 to their trace, but 211 of 212 counted: a stop dropped the SLI count and request span of a request still writing its ledger row ([record](docs/measurements/2026-12-14-release-candidate.md)). Fixed in PR #27 (merged, `main` at 7bf023e): the gateway waits up to 10 s for running requests before closing the stores and telemetry. On `main`, run `s7-mxn89iop`: **212 of 212 counted, 210 of 210 traces with every span**, 221 of 221 ledger rows filled, 0 duplicate attempts, 0 holds left open; the shutdown repro 10 of 10 logged; `npm run check` 592 of 592 with the stores required, CI run 49282111948 592 of 592 ([record](docs/measurements/2026-12-14-telemetry-main-7bf023e.md)); again on 75ed6b7 (with PR #28): 212 of 212, 210 of 210, and the shutdown repro 10 of 10 counted and traced ([record](docs/measurements/2026-12-14-telemetry-main-75ed6b7.md)) | — |
| F23 | Local Grafana dashboard | Complete | `observability/dashboards/failoverlm.json`; confirmed on Prometheus 3.16 (Stop 15) | — |
| F24 | SLO document (exercise 7) | Complete | [`docs/slo.md`](docs/slo.md) on `main` (PR #21): the SLI, SLO 99.5% / 30 days and why, the error budget, the alerts, six panels; `slo-doc.test.ts` 2 of 2. Stop 15's gap closed: a caller that leaves before any answer is `abandoned`, bad; the `telemetry` test fails on the old line | ADR 0007 approval (D5) |
| F25 | Burn-rate alerts (v1, decided 14 Dec) | Complete | `observability/alerts/failoverlm-slo.rules.yml` on `main` (PR #21): 5 recording rules, 3 alerts (14.4× and 6× page, 1× ticket); `test/alerts.test.ts` runs promtool 3.16 in the suite and in CI: 8 rules valid, 6 scenarios of synthetic traffic pass (outage, Stop 15 abandoned vs `client_closed`, slow leak, budget overspent, healthy); a 20× threshold fails it | — |

## Measured against targets

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| M1 | Reliability targets (7 rows) | Complete | All met; dated records from 10 Dec, and all met again on the release candidate, 14 Dec ([record](docs/measurements/2026-12-14-release-candidate.md)); and again on the release code, 21 Dec (fc352b6): 0 of 2,700, 0 of 2,400, 0 of 2,400 across dialects, 0 of 300 charged twice, a stall found at the limit + 1 to 4 ms, 0 calls to an open circuit, clean joins 52 / 54 ([record](docs/measurements/2026-12-21-release-numbers.md)) | — |
| M2 | Cost and budget targets (5 rows) | Complete | 5 of 5 met on exercise 4's code in three runs on the branch, and again on `main` after the merge (run 0a6d0b2c): 0% stuck (3 of 66 crashed), $0 over the cap, 0 of 50 after it, 0 of 300 charged twice, 499 of 499 attributed; [record](docs/measurements/2026-12-14-money-exercise-4.md); again on the release candidate, three runs: 0%, $0, 0 of 50, 0 of 300, 501 of 501, 507 of 507, 492 of 492 ([record](docs/measurements/2026-12-14-rc-money.md)); again on the release code (fc352b6, 21 Dec), three runs: 0%, $0, 0 of 50, 0 of 300, 493 of 493, 516 of 516, 518 of 518 ([record](docs/measurements/2026-12-21-release-money.md)) | — |
| M3 | Security targets (5 rows) | Complete | All met, 14 Dec record; again on the release candidate: 0 of 30, 0 of 34, 23.1 ms, 0 log lines, 5.000 s ([record](docs/measurements/2026-12-14-rc-security.md)); again on the release code (fc352b6, 21 Dec): 0 of 30, 0 of 63, 32.4 ms at worst (16 shapes; 29.4 ms on 15 Dec), 0 log lines, 5.000 s ([record](docs/measurements/2026-12-21-release-security.md)) | — |
| M4 | Latency the gateway adds, alone and under load | Complete | Both NUMBERS rows rerun on the final code, 14 Dec, on `main` (PR #21): first token +7.4 / +9.0 ms with a fallback, +2.1 / +3.7 ms with one target; under load within target up to 100 in flight (about 445 a second; worst p95 +18.3 ms first token, +20.9 ms whole answer). 200 in flight not judged (harness noise 80 ms). [record](docs/measurements/2026-12-14-latency.md), raw reports beside it. Budgets, keys and telemetry off. Again on the release candidate: +7.3 / +9.1 ms with a fallback, +2.4 / +3.9 ms with one target; within target up to 100 in flight (worst p95 +19.2 ms first token, +23.9 ms whole answer); 200 not judged (harness noise 39–44 ms) ([record](docs/measurements/2026-12-14-rc-latency.md)). Again on the release code (fc352b6, 21 Dec): +7.7 / +9.9 ms with a fallback, +2.3 / +4.1 ms with one target; within target up to 100 in flight (worst p95 +17.5 ms first token, +19.1 ms whole answer); 200 not verified (harness noise 82 ms) ([record](docs/measurements/2026-12-21-release-latency.md)) | — |
| M5 | Quality and evaluation targets (5 rows) | Complete | All met: 3 task types, 0 of 360 invalid, 3 of 3 compared, 150 recorded, the chart; again on the release candidate: 360 runs the same as 11 Dec, 0 invalid, 3 of 3 compared, 210 recorded, the chart on 60 tickets ([record](docs/measurements/2026-12-14-release-candidate.md)); again on the release code (fc352b6, 21 Dec): 3 task types, 0 of 360 invalid (7 repaired), 3 of 3 compared, 210 recorded, the chart on 60 tickets; the per-ticket outputs were not all those of 14 Dec ([record](docs/measurements/2026-12-21-release-numbers.md)) | — |
| M6 | Observability targets (2 rows) | Complete | Both met on `main` after PR #27 (7bf023e, run `s7-mxn89iop`): **210 of 210** followed from their cost row to their trace, every span there; **212 of 212 counted** (180 prompt runs, 32 chats) ([record](docs/measurements/2026-12-14-telemetry-main-7bf023e.md)). Earlier: 9 Dec 150 of 150, 152 of 152; release candidate 210 of 210, 211 of 212, not met (the shutdown race, F22) ([record](docs/measurements/2026-12-14-release-candidate.md)). Again on the release code (fc352b6, 21 Dec, run `s7-mxxe13an`): 210 of 210, every span there; 212 of 212 counted ([record](docs/measurements/2026-12-21-telemetry.md)) | — |
| M7 | Test suite green in CI | Complete | CI green on `main` (PR #23 merge, ff80d6d, 14 Dec, run 49240789135): 589 tests, 589 pass, 0 fail, 0 skipped, 0 to-do; and after PR #27 (7bf023e, run 49282111948): 592 of 592; on 75ed6b7 (run 49287198242): 596 of 596; after PR #32 (cbb9f63, 21 Dec, run 50799679864): 649 of 649; after PR #34 (2eedff4, 21 Dec, run 50809286930): 653 of 653 | Keep green |
| M8 | Every exercise spec passing | Complete | 0 to-do on `main` (PR #23, ff80d6d): every exercise spec from 1 to 7 and the Gemini recording test pass, in CI and locally with the stores and Docker required (589 of 589); still 0 to-do after PR #27 (7bf023e: 592 of 592, 0 skipped) and on 75ed6b7 (596 of 596, 0 skipped, 0 to-do) | Keep at 0 to-do |
| M9 | Checked against real providers | Complete | Ollama (joins, evals, telemetry), OpenRouter (one recording) and Gemini (one recording, eight more calls, one request answered through the gateway). One real failover too: Gemini missed the 10 s first-token limit and local mistral answered, with both attempts on the ledger and the trace. Outage rates are still measured against the fake (real providers can't fail on command). Merged in PR #23 and rechecked on `main`: two more real failovers (Gemini past the example's 60 s first-token limit, mistral answered), each with both attempts on the ledger and a 3-span trace | — |

## Documentation

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| D1 | `NUMBERS.md`, every row dated | Complete | 26 targets, every row dated; all 26 measured again on the release candidate, 14 Dec: 25 met, row 26 not (211 of 212, the shutdown race); both observability rows measured again on `main` after the fix (7bf023e): 26 of 26 met. All 26 measured again on the release code, 21 Dec (fc352b6): 26 of 26 met ([summary](docs/measurements/2026-12-21-release-numbers.md)). The earlier value is kept beside each new one | Keep current |
| D2 | Study handbook (`npm run handbook`) | Complete | 52 pages, rebuilt 14 Dec with the release-candidate numbers, and again after PR #27's verification on `main` and the merges of PRs #26 and #28 (progress counts this checklist); 53 pages after PRs #32 and #34 (21 Dec) | Rebuild after each change |
| D3 | `README.md` accurate, with the final numbers | Complete | On `main` (PR #21): build status per slice with its PRs, what the router and fallback do, the 14 Dec latency numbers, the SLO and alerts, links to this file, DECISIONS and FAILURES; the Gemini lines since PR #23. PR #26 (merged 32ad4ca) fixed the status line and gave the Gemini free tier's limits. **Checked on `main` at 75ed6b7, 14 Dec: not accurate yet.** (1) Numbers that aren't the final ones: 504 of 504 attributed "with trace IDs", 240 runs, 150 requests and 161 rows, the 9 Dec chart on 40 tickets, the morning's latency called "the final code", and "120 prompt runs" (lines 80–99, 164; NUMBERS.md has the newer values). (2) The quick start fails as written: with `.env.example`'s blank `OPENROUTER_API_KEY` the gateway refuses all three configs the README starts it with, and the README doesn't say a key is needed. (3) Lines 106–107 say `docs/decisions/` records what LiteLLM, Portkey and OpenRouter do, checked against their documentation; no record does ([record](docs/measurements/2026-12-14-main-75ed6b7.md)) **Corrected 15 Dec (af331d1), merged in PR #30 (61d37ba):** every claim checked against the code and the records, the numbers labelled with the code they were measured on, and the setup steps run from a clean clone; an independent review of the new text; `npm run check` 596 of 596 ([record](docs/measurements/2026-12-15-readme-check.md)). **Checked on `main` at 61d37ba, 15 Dec:** read in full again, its numbers against their records, the local-only setup run with no key, every link; `npm run check` 596 of 596, and in CI (run 49479446760) | — |
| D4 | `docs/architecture.md` current | Complete | On `main` (PR #21): the router as built, both checkpoints, exercise 4's holds, abandoned requests, the SLO and its alerts, the 14 Dec scaling numbers; the Gemini dialect as checked against Google (PR #23) | Keep current |
| D5 | Decision records accepted | Complete | 8 of 8 accepted. 0003 to 0008 accepted by Harshan on 14 Dec, on built, tested and measured evidence merged and verified on `main`; each status line says what decided it | — |
| D6 | `COMPLETION_CHECKLIST.md` (this file) | Complete | Merged in PR #20, 14 Dec | Keep it current |
| D7 | `DECISIONS.md`: every decision in one place | Complete | Merged in PR #20, 14 Dec | Keep it current |
| D8 | `FAILURES.md`: what failed, how it was found, what fixed it | Complete | Merged in PR #20, 14 Dec | Keep it current |

## Release

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| R1 | Open-source licence | Complete | `LICENSE`, Apache-2.0 | — |
| R2 | `.env.example`; no secret in any merged change | Complete | GitGuardian passes on every pull request | — |
| R3 | Secret and attribution scan of the whole history | Complete | Run on the final history, 22 Dec, right before going public: `main` at 1720599 (PR #41 merged), 80 refs (39 branches, 41 pull-request refs), 153 commits: gitleaks 8.30 found no leaks (111 commits with changes; the other 42 are merges); every author and committer is Harshan (gmail, or GitHub's noreply on GitHub merges); no AI trailer or footer in any message, no coding-assistant or `.env` file in any of 293 paths, no employer name, work domain, local path or key shape in any of 870 file revisions; 41 pull requests, 0 comments, issues or releases; and all 86 Actions run logs clean. Nothing was committed between the scan and going public; the tag's message and the release text were checked by hand ([record](docs/measurements/2026-12-22-release-day.md)). Before: clean on 22 Dec to 4e304d8 ([record](docs/measurements/2026-12-22-history-scan.md)), 21 Dec to 580b12b ([record](docs/measurements/2026-12-21-history-scan.md)) and 14 Dec to d134c8d ([record](docs/measurements/2026-12-14-history-scan.md)) | Every later commit is checked before it's pushed |
| R4 | End-to-end check from a fresh clone | Complete | Fresh clone of `main` at e061168, 21 Dec: `npm ci` (0 vulnerabilities), the check 653 of 653 with the stores required, 0 skipped; real requests through the gateway with budgets, the ledger and telemetry on: Ollama answered; OpenRouter answered (gemma-4-31b, free; usage exact on its ledger row, a trace, counted in Prometheus); a hosted 401 failed over to mistral, and the 401 was checked again straight at OpenRouter; **Gemini answered through the native adapter on `gemini-flash-lite-latest`** (usage exact on the ledger row and on the span, counted in Prometheus). `gemini-flash-latest`, then the example's model, answered none of 14 calls (503 ×13, no first token in 110 s ×1); the criterion names no model ([record](docs/measurements/2026-12-21-fresh-clone.md)). Counted on the lite model on Harshan's call, 22 Dec, and the example config now names it (DECISIONS.md). The first check, on d134c8d (14 Dec), met three of the four ([record](docs/measurements/2026-12-14-fresh-clone.md)) | — |
| R5 | Repo public | Complete | Public since 22 Dec 2026, 07:44 UTC, on Harshan's word, after the R3 scan and the tag. Checked without signing in: the repo, the release and a file at the tag all open ([record](docs/measurements/2026-12-22-release-day.md)) | — |
| R6 | Ship post (decided 14 Dec: one post, kickoff and midpoint folded in, public the same day) | Pending | — | **Parked by Harshan on 22 Dec 2026:** the post comes later, on his call, and he writes it. Release gate item 7 asked for it the same day as the tag and public (22 Dec); that part isn't met, and the gate is left as written |
| R7 | v1 frozen: tag, release notes, final architecture, test results, limitations | Complete | Tagged 22 Dec, 07:20 UTC, on Harshan's approval: annotated `v1.0.0` on `main` at 1720599, after the R3 scan, with the GitHub Release "FailoverLM v1.0.0" from the release notes ([record](docs/measurements/2026-12-22-release-day.md)). The documents: 22 Dec, merged in PR #39 (4e304d8; CI on `main` 653 of 653 with the stores required): release notes ([`RELEASE_NOTES.md`](RELEASE_NOTES.md)); limitations, each with its source ([`docs/limitations.md`](docs/limitations.md)); the architecture's numbers moved to the release code ([`docs/architecture.md`](docs/architecture.md)); test results: 653 of 653 with the stores required, 0 skipped, and CI on `main` at 66946fc the same ([record](docs/measurements/2026-12-22-release-tests.md)); version 1.0.0 in `package.json`. Since fc352b6, where every number was measured, only the documents, the version field and the Gemini example's model name changed (no NUMBERS row uses Gemini) | — |

## Needs Harshan

| What | Unblocks |
|---|---|
| Approve each pull request, and say "push" | Every merge |
| Write and post the ship post. Parked by Harshan on 22 Dec 2026, for later; the gate's "same day" isn't met (see the R6 row) | R6 |

## The release gate (all must hold)

1. Every line above is Complete.
2. `npm run check` green locally with the stores up, and in CI.
3. Every NUMBERS row met and measured on the code being released.
4. The fresh-clone check (R4) and the history scan (R3) pass.
5. Every ADR accepted, or changed with a dated reason.
6. README, architecture and limitations match the code.
7. Then tag v1 (R7), make the repo public (R5) and post (R6), the same day.

## After v1 (study phase, not counted above)

Decided 14 Dec 2026: study comes after completion. The explain-backs of exercises 3, 5 and 6; the
answers to the Lesson 1–8 and Stop 1–17 questions; the interview answers in the mastery repo.

## v1.1 (branch `feature/v1.1-web`, not merged)

Closed on 30 Dec 2026 (Harshan): v1.1 ships the operator console, tiered routes with the heuristic scorer, and
tools over MCP. The kNN scorer, its embedder, the strong tier's repair and their measured runs move to v1.2
([ADR 0010](docs/decisions/0010-routing-by-difficulty.md), "Scope for v1.1"). The marks are the ones above.
Nothing here is merged, so nothing counts as Complete yet.

| Awaiting merge | In progress | Pending |
|---|---|---|
| 10 of 11 | 0 | 1 |

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| V1 | Operator console: ten pages over the config, Prometheus and the gateway's API; read-only, loopback only ([ADR 0009](docs/decisions/0009-console.md)) | Awaiting merge | Vitest 186 of 186; Playwright @@E2E@@; axe (WCAG 2.2 AA) in every page's browser test, light and dark. Checked against the real gateway on 23 Dec (breaker, budget, keys, gateway down). Three pages are known gaps, each saying why: the request log, API keys, budget balance ([gaps](docs/console/integration-gaps.md)) | Harshan's walkthrough as product owner; ADR 0009 |
| V2 | The console reads tiered routes; the playground says which tier answered | Awaiting merge | `web/test/tiers.test.tsx` 6, `config-parity` 7 (the console's reading against the gateway's `resolveRoute`), `e2e/playground.spec.ts` "a tiered route says which tier answered" (fast, then strong, on the local stack) | — |
| V3 | Both tiers measured on 200 labelled items (D0) | Awaiting merge | Fast 111 of 200, strong 184 of 200, through the gateway ([record](docs/measurements/2026-12-29-routing-tiers.md)) | — |
| V4 | Tiered routes, the heuristic scorer, `reasoning` on a target (D1) | Awaiting merge | Tests in `npm run check`; the heuristic keeps 83% of all-strong's quality on held out, **target 95% not met**, shipped as a known limit on Harshan's call (30 Dec) ([record](docs/measurements/2026-12-29-heuristic-curve.md)); thinking off answers 60 of 60 inside 150 tokens ([record](docs/measurements/2026-12-29-qwen3-no-thinking.md)) | — |
| V5 | `/mcp`: `list_routes`, `budget_status`, tool scope, Origin, the lock (M1) | Awaiting merge | `test/mcp.test.ts` 22; `npm run tools:lock -- --check` passes | — |
| V6 | `ask`, `via`, cancellation, spans (M2) | Awaiting merge | `test/mcp-ask.test.ts` 15 | — |
| V7 | `prompt.<id>`, the stdio bridge, the adversarial cases (M3) | Awaiting merge | `test/mcp-prompts.test.ts` 20, `mcp-stdio` 11, `mcp-adversarial` 24 (21 attacks, 0 got through) | — |
| V8 | `authorizeToolCall`, the exercise ([ADR 0011](docs/decisions/0011-tools-over-mcp.md), decision 7) | Moved to a later version (31 Dec) | A placeholder on the call path; its spec, `test/mcp-authorize.test.ts`, has 19 cases marked to-do. The key's tool list, the schemas and the chat path hold the 21 adversarial cases without it | Harshan writes it later; then the adversarial cases run again |
| V9 | MCP measured (M4): interop, parity, failover, budget, redaction, overhead | Awaiting merge | 7 of 8 rows met ([NUMBERS](NUMBERS.md), "Tools over MCP"). Parity 81 of 100: every miss is a reset after a long answer, the same over HTTP; open in [FAILURES](FAILURES.md). The official client connects only when set to negotiate | Decided 31 Dec: the reset is a known limit in v1.1 and the first fix of v1.2; `/mcp` stays on 2026-07-28 only |
| V10 | Release documents: README, release notes, limitations, architecture, NUMBERS, ADRs 0009 to 0011 | Awaiting merge | Updated 30 Dec on the branch | Status lines move to "released" when it's tagged |
| V11 | Every check green on the branch | Awaiting merge | `npm run check` with the stores required: 804 tests, 785 pass, 0 fail, 0 skipped, 19 to-do (V8's spec); Vitest 186 of 186; Playwright as in V1 | CI on the pull request, then on `main` |
| V12 | Merged, CI green, tagged `v1.1.0` | Pending | — | Harshan: "push", the pull request, the merge, the tag |

**Needs Harshan (v1.1):** ADR 0009 and the product-owner walkthrough (V1); "push", the merge and the tag (V12);
the post.

## Changes to this checklist

- **31 Dec 2026 (v1.1's open points):** Harshan parked `authorizeToolCall`; V8 moves to a later version and leaves
  v1.1's count, now 11 lines. V9's two open questions are decided ([`DECISIONS.md`](DECISIONS.md)): **10 awaiting
  merge, 1 pending.** Two tests and one script failed when the folder's path has a space in it; fixed. Two packages
  used only by the linters updated for a moderate advisory; `npm audit` 0 in both. `CONTRIBUTING.md` and
  `SECURITY.md` added. The study handbook (D2) moved out of this repo: it's the author's own study notes, not
  something the gateway needs; v1.0.0's tag keeps its copy. **v1's count doesn't change: 48 of 49 (98%).**

- **30 Dec 2026 (v1.1 closed):** a v1.1 section added: 12 lines, 9 awaiting merge, 1 in progress, 2 pending.
  The kNN scorer and its runs moved to v1.2 (Harshan). **v1's count doesn't change: 48 of 49 (98%).**

- **22 Dec 2026 (R6 parked):** Harshan parked the ship post (R6) for later; it stays Pending, and v1 isn't
  COMPLETE until it's posted. Release gate item 7 asked for the post the same day as the tag and public; that
  part isn't met, and the gate is left as written. R5 checked again the same day: the repo is public.
  **No count changes: 48 of 49 (98%).**

- **22 Dec 2026 (release day: the scan, the tag, public):** The history scan ran on the final history (`main` at
  1720599) right before going public, the Actions logs with it: clean (**R3 Complete**). Harshan approved the tag:
  annotated `v1.0.0` on 1720599, with a GitHub Release from the release notes (**R7 Complete**). The repo went
  public at 07:44 UTC on Harshan's word (**R5 Complete**). The scan had been planned after one more commit, the
  checklist recording the tag; it ran before the tag instead, and nothing was committed between the scan and going
  public, so everything that went public had been scanned. The tagged code checked again the same morning: 653 of
  653 with the stores required, 0 skipped, typecheck and lint clean, `npm audit` 0 ([record](docs/measurements/2026-12-22-release-day.md)). The two
  release-day rows under Needs Harshan are replaced by the post. **48 of 49 (98%).** Left: the ship post (R6),
  Harshan's.

- **22 Dec 2026 (release day):** R4 stays counted on `gemini-flash-lite-latest` (Harshan), and the Gemini example
  config now names that model, pinned by a test (DECISIONS.md); the shipped example answered through the gateway
  ([record](docs/measurements/2026-12-22-gemini-example.md)). GitHub's repo description was updated, so its row
  under Needs Harshan is gone. **No count changes: 45 of 49 (92%).** Next: the history scan once more (R3), then
  the tag on Harshan's approval (R7), public (R5) and the post (R6).

- **22 Dec 2026 (the history scan, R3, after the release documents):** PR #39 merged and green on `main`
  (4e304d8, 653 of 653 with the stores required). The whole history GitHub holds, to 4e304d8, scanned again:
  clean in every check ([record](docs/measurements/2026-12-22-history-scan.md)). **R3 stays in progress:**
  this record's own pull request adds commits after it, and so does release day (the checklist recording the
  tag), so it runs once more right before going public. **No count changes: 45 of 49 (92%).** R3 and R7 in
  progress; R5 and R6 pending.

- **22 Dec 2026 (R7, the release documents):** the release notes, a limitations page that gathers every known
  limit with its source, the architecture's numbers on the release code, and the test results on the code
  being released (653 of 653, the stores required, 0 skipped). Version 1.0.0. Release gate item 6 (README,
  architecture and limitations match the code) checked against every code change since the README's
  claim-by-claim check (61d37ba, 15 Dec): PRs #32 and #34, which the documents already describe. **R7 in
  progress:** the tag waits for release day. A wording slip in the release summary (PR #32's fixes) has a
  dated correction beside it. **No count changes: 45 of 49 (92%).** R3 and R7 in progress; R5 and R6 pending.

- **21 Dec 2026 (the history scan, R3, again):** the whole history GitHub holds, to 580b12b (after PR #37), scanned
  again: clean in every check ([record](docs/measurements/2026-12-21-history-scan.md)). **R3 stays in progress:**
  its criterion is the final history, and the release pull request (R7) and this record's own pull request add
  commits after it, so it is run once more right before going public. **No count changes: 45 of 49 (92%).**

- **21 Dec 2026 (every NUMBERS row on the release code):** all 26 rows measured again on `main` at fc352b6, the
  code being released (release gate item 3): **26 of 26 met** ([summary](docs/measurements/2026-12-21-release-numbers.md)). The last full
  rerun (d134c8d, 14 Dec) came before PRs #27, #28, #32 and #34. M1 to M6 and D1 list the new values; latency at
  200 in flight is still not verified (harness noise 82 ms). Worth knowing: redaction's worst case is 32.4 ms
  against 40 ms, and temperature-0 outputs on the local models were not word for word those of 14 Dec. No line
  changes status: **45 of 49 (92%).** R3 in progress; R5 to R7 pending.

- **21 Dec 2026 (R4, the fresh-clone check, met on `main`):** a fresh clone of e061168 with its own Valkey, Postgres
  and observability stack: `npm ci` with 0 vulnerabilities; `npm run check` 653 of 653 with the stores required, 0
  skipped; then real requests through the gateway with budgets, the ledger and telemetry on. Ollama, OpenRouter, a
  forced 401 failing over to mistral, and Gemini through the native adapter all met, each with its ledger row, trace
  and count ([record](docs/measurements/2026-12-21-fresh-clone.md)). **The model, stated so the call can be
  reversed:** Gemini answered on `gemini-flash-lite-latest`. The shipped example's `gemini-flash-latest` answered
  none of 14 calls today (503 ×13, no first token in 110 s ×1), and the example is unchanged. The criterion names no
  model, so R4 counts as met; if it must be met on the example's model, R4 goes back to in progress and the count to
  44 of 49. **R4 Complete: 45 of 49 (92%).** R3 in progress; R5 to R7 pending.

- **21 Dec 2026 (PR #34 merged, the `settle_failed` log name on `main`):** merged at 13:17 UTC (2eedff4); the
  files on `main` are identical to the reviewed commit, f2e5edf. CI on `main` (run 50809286930): 653 of 653 with
  the stores required, 0 skipped, as on the pull request (run 50806760557). `FAILURES.md` has nothing open;
  its last item says merged, and the review row under Needs Harshan is gone. **No count changes: 44 of 49
  (90%).** R3 and R4 stay in progress; R5 to R7 pending.

- **21 Dec 2026 (the `settle_failed` log name, on a branch):** a failed settle or release is logged as
  `settle_failed` again, with `step` saying which; the logger keeps its own time and event name, and its type
  refuses a field with either name. On `fix/settle-failed-log-name` from 23c09f7: 3 new tests fail on the old
  code and the typecheck fails on it twice; with the fix, `npm run check` passes (the store suites skipped
  locally: the stores weren't running). Not a line of this checklist, and not merged: **no count changes, 44
  of 49 (90%).** R3 and R4 stay in progress; R5 to R7 pending.

- **21 Dec 2026 (PR #32 merged, the three fixes on `main`):** merged at 12:22 UTC (cbb9f63); the files on
  `main` are identical to the reviewed commit, 6ce2f44. CI on `main` (run 50799679864): 649 of 649 with the
  stores required, 0 skipped, as on the pull request. Locally the stores weren't running, so the
  store suites were skipped there: 612 of 612. The four items in `FAILURES.md` now say merged, and the
  review row under Needs Harshan is gone. Not measured again on `main`: the two security values and the
  failover rows from the branch, whose code is the same; the release gate's rerun of every NUMBERS row
  covers them. **No count changes: 44 of 49 (90%).** R3 and R4 stay in progress; R5 to R7 pending.

- **15 Dec 2026 (three approved fixes, on a branch):** Harshan approved three fixes for v1, built on
  `feature/v1-three-decisions` from 427bcdd: split personal numbers are redacted
  ([record](docs/measurements/2026-12-15-redaction-split-numbers.md)), older claims outside the README are
  corrected, and a 429 rests only the model it limits (OpenRouter) and keeps to the wait in its body (Gemini;
  [record](docs/measurements/2026-12-15-rate-limits.md)). On the branch: `npm run check` 649 of 649 with the
  stores required; failover measured again, 0 of 2,700 failed before the first token and 0 calls
  to an open circuit ([record](docs/measurements/2026-12-15-failover.md)), 0 of 2,400 mid-stream
  ([record](docs/measurements/2026-12-15-midstream.md)). None of them is a line of this checklist, and none is merged, so
  **no count changes: 44 of 49 (90%)**. After a merge they need the check on `main`, and the release gate's
  rerun of every NUMBERS row covers the changed code. R3 and R4 stay in progress; R5 to R7 pending.

- **15 Dec 2026 (PR #30 merged, the README checked on `main`):** on 61d37ba, from a fresh worktree with
  `npm ci`: `npm run check` 596 of 596 with the stores required, and in CI (run 49479446760). The README
  read in full again, its numbers checked against their records, and its local-only setup run with no key
  ([record](docs/measurements/2026-12-15-readme-check.md)). D3 is now complete by the rule above, not only
  on instruction. Official 44 of 49 (90%), all of it on `main`. R3 and R4 stay in progress; R5 to R7
  pending.

- **15 Dec 2026 (the README corrected, on a branch):** every claim in the README checked against the code,
  the records and a running gateway; the wrong and over-broad ones corrected (af331d1), and the setup
  steps run from a clean clone ([record](docs/measurements/2026-12-15-readme-check.md)). D3 complete, counted
  on Harshan's instruction before the merge (the rule above would mark it awaiting merge): 44 of 49 (90%).
  R3 and R4 stay in progress; R5 to R7 pending.

- **14 Dec 2026 (PRs #28 and #26 checked on `main`):** on 75ed6b7, from a fresh worktree with `npm ci`:
  `npm run check` 596 of 596 with the stores required. F1 complete: the 10 unreadable targets each get a
  400 from a live gateway, which keeps serving, then answers a real chat. D3 stays in progress: an
  independent review of the README, checked again by hand, found numbers that aren't the final ones, a
  quick start that fails without an OpenRouter key, and one untrue sentence about `docs/decisions/`.
  Regression on 75ed6b7: failover 0 of 2,700 and 0 calls to an open circuit; every money target met;
  telemetry 212 of 212 and 210 of 210; the shutdown repro 10 of 10
  ([record](docs/measurements/2026-12-14-main-75ed6b7.md)). Official 43 of 49 (88%).

- **14 Dec 2026 (after PR #27):** the shutdown fix merged (`main` at 7bf023e) and verified on `main`
  from a fresh worktree: `npm run check` 592 of 592 with the stores required, CI 592 of 592 (run
  49282111948), and `measure:telemetry` (run `s7-mxn89iop`) 212 of 212 counted, 210 of 210 traces with
  every span, the ledger without duplicates or gaps
  ([record](docs/measurements/2026-12-14-telemetry-main-7bf023e.md)). F22 and M6 complete; NUMBERS 26 of
  26. Two lines back to in progress, both found by the release audit: F1 (one unauthenticated `GET //`
  stopped the gateway) and D3 (the README on `main` was out of date). Their fixes, PR #28 and PR #26,
  were merged the same day (5bac1fa, 32ad4ca); both stay in progress until verified on `main`. Official stays 42 of 49 (86%). R3 and R4 stay in progress; R5 to R7 pending.

- **14 Dec 2026 (release-candidate verification):** every NUMBERS row measured again on the code on
  `main` (d134c8d): 25 of 26 met; requests counted by the metrics 211 of 212, a shutdown race, fixed in
  PR #27. F22 and M6 back to in progress until it's merged and measured on `main`: official 42 of
  49 (86%). R4 run on a fresh clone: Ollama, OpenRouter and the fallback met, Gemini not (Google's free
  tier answered none of 22 calls, and its daily quota ran out), so R4 is in progress. R3 passed again on the release candidate's
  history; it stays in progress until the final history. Harshan's call on the Gemini timer (keep the
  example's 60 s and 120 s, defaults unchanged, document the free-tier latency) is done: the
  documentation is PR #26.

- **14 Dec 2026 (decision records):** Harshan accepted ADRs 0003 to 0008 on their evidence; each
  status line now says what decided it. D5 complete: official 44 of 49 (90%).

- **14 Dec 2026 (after PR #23):** the Gemini check merged (ff80d6d) and verified on `main`: CI green
  (run 49240789135), and locally with the stores and Docker required 589 tests, 589 pass, 0 fail, 0
  skipped, 0 to-do. The recording on `main` is byte for byte the one recorded; the adapter's code is
  unchanged (its header comment only); the defaults are still 10 s and 60 s, the 60 s and 120 s only
  in the Gemini example. Rechecked live on `main`: Google's free tier was slower at 08:10 UTC (first
  bytes after 52 s, called directly), so two requests through the gateway failed over to mistral at
  60.0 s, inside the 120 s deadline, each with both attempts on the ledger and a 3-span trace. F4, M8
  and M9 complete: official 43 of 49 (88%). M7's evidence moved to this merge; ADR 0008 ready for
  approval.

- **14 Dec 2026 (Gemini):** with Harshan's free AI Studio key, the Gemini dialect checked against
  Google: a real stream recorded and read by the parser (the suite's last to-do now passes: 0 to-do),
  ADR 0008's questions answered, one request answered by Gemini through the gateway with Google's usage
  on the ledger row and its trace, and a real first-token timeout failing over to mistral. Harshan's
  call on the timer: the example config gives Gemini 60 s and the route 120 s (defaults unchanged), and
  Gemini then answered the example route. F4, M8 and M9 verified on their branch and marked awaiting
  merge. Official stays 40 of 49 until the merge.

- **14 Dec 2026 (after PR #21):** exercise 7 merged (dea85dd) and verified on `main`: CI green, 588
  tests, 587 pass, 0 fail, 0 skipped, 1 to-do; the SLO spec, both alert tests (promtool: 8 rules, every
  scenario) and the abandoned and client_closed tests pass; the latency record and NUMBERS rows are
  on `main`. F24, F25, M4, D3 and D4 complete: official 40 of 49 (82%). M7's evidence moved to this
  merge; ADR 0007 ready for approval.

- **14 Dec 2026 (exercise 7):** after PR #20's merge and the rerun on `main`, F14, F15, M2, D6, D7 and
  D8 counted complete: official 35 of 49 (71%). F24, F25 (exercise 7 and the alerts), M4 (latency
  rerun), D3 and D4 verified on the exercise 7 branch and marked awaiting merge. M7's evidence moved
  to the PR #20 merge; M8 down to 1 to-do. R3 run on the whole history so far and passed: in progress
  until it's rerun on the final history.

- **14 Dec 2026 (exercise 4):** F14, F15 and M2 verified on the exercise 4 branch, with evidence,
  and marked awaiting merge (a status added for this); M8 in progress (3 to-do left). Official stays
  29 of 49 (59%) until the merge and a rerun on `main`.
- **14 Dec 2026 (later):** Harshan's decisions: exercise 4's Lua written for him, which he reviews
  (F14); explain-backs after v1; release checks before going public. D2 to D5 evidence updated after
  the docs corrections; no status changed.
- **14 Dec 2026:** first version, from the audit. Posts reduced to one (R6) and burn-rate alerts
  added to v1 (F25), both by Harshan's call the same day. F15's open double count found in the
  checkpoint 2 notes after the audit.
