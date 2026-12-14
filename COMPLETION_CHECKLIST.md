# FailoverLM v1: completion checklist

**Official state on 14 Dec 2026: 29 of 49 requirements complete (59%),** counting merged and verified
work only. 3 more (F14, F15, M2: exercise 4, the rebuild, the money targets) are verified on the
exercise 4 branch and **awaiting merge**; they count once merged, with CI green and the stuck-budget
measurement rerun on `main` (then 32 of 49). 7 are in progress and 10 are pending. v1 is COMPLETE
only when every line below is Complete and the release gate at the bottom has passed.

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
[`NUMBERS.md`](NUMBERS.md), and the release steps. v1.1 (routing by difficulty, tools over MCP, a
dashboard) is not part of it.

Production-ready: **not claimed for any part.** v1 runs locally (`docker compose`) and has had no
production traffic (evidence level: Project). Breaker state and rate limits are per process; Postgres
row-level security isn't built; names and street addresses pass the redaction.

## By area

| Area | Complete | Awaiting merge | In progress | Pending | Official |
|---|---|---|---|---|---|
| Features | 20 of 25 | 2 | 1 | 2 | 80% |
| Measured against targets | 5 of 9 | 1 | 3 | 0 | 56% |
| Documentation | 2 of 8 | 0 | 3 | 3 | 25% |
| Release | 2 of 7 | 0 | 0 | 5 | 29% |
| **All** | **29 of 49** | **3** | **7** | **10** | **59%** |

## Features

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| F1 | OpenAI-compatible streaming endpoint | Complete | `openai-compatible`, `server`, `sse-*` tests; overhead in NUMBERS | — |
| F2 | Ollama adapter | Complete | Real local models in the join and eval runs; a recorded Ollama stream in `stream-contract` | — |
| F3 | OpenRouter adapter | Complete | One real OpenRouter stream recorded (checkpoint 1) in `stream-contract` | — |
| F4 | Gemini adapter (the second hosted dialect) | In progress | `gemini.test.ts` against the fake's reading of Google's reference; cross-dialect failover 0 of 2,400. A real call is **Not Verified**: no key | Gemini key (Harshan), then one recorded stream |
| F5 | Fake provider that fails on command, both dialects | Complete | `fake-provider.test.ts`; every reliability number runs through it | — |
| F6 | Routes from config, fallback chain | Complete | `chain`, `routing` tests; 0 of 2,700 failed | — |
| F7 | First-token, token-gap and total timers; retries; error classes | Complete | `failover`, `chain` tests; stall detected at the limit + 2 ms | — |
| F8 | Circuit breaker | Complete | `circuit-breaker.test.ts`; 0 calls to an open circuit | — |
| F9 | Mid-stream failover without charging twice | Complete | `continuation`, `money-gateway` tests; 0 of 2,400 failed, 0 of 300 charged twice | — |
| F10 | Join cleaner (exercise 3) | Complete | `join-cleaner`, `join-rules` tests; 52 of 54 clean by prefill (96%, target 95%) | — |
| F11 | Honest error when every target fails, with Retry-After | Complete | `failover`, `server` tests (checkpoint 1, PR #14) | — |
| F12 | Postgres ledger, every request attributed | Complete | `ledger.test.ts`; 504 of 504 rows with customer, feature and cost | — |
| F13 | Budgets checked before spending, 402 when spent | Complete | `money`, `money-gateway` tests; 0 of 50 after the cap, $0 over it | — |
| F14 | Crash-safe expiring holds (exercise 4) | Awaiting merge (verified on the branch, 14 Dec) | `reserve.lua`, `settle.lua` (given 14 Dec); `budget-holds.test.ts` 17 of 17 (10 were to-do; a deliberately broken script fails it); budget stuck after crashes 24% → 0% in three runs, the last on the final code; one round trip, 0.17–0.18 / 0.21–0.22 ms; [record](docs/measurements/2026-12-14-money-exercise-4.md) | Harshan's review |
| F15 | Rebuild today's budgets from the ledger | Awaiting merge (verified on the branch, 14 Dec) | `money-rebuild.test.ts`: 6 tests on real Valkey and Postgres run the rebuild itself; the double count is closed (`rebuild.lua` marks what it counts; 3 tests fail without the marks); the real command checked with `--dry-run`. Left by design: a settle between the read and the write drops out of `spent`, and a second run restores it | Harshan's review, the merge, a rerun on `main` |
| F16 | Prompt registry: versions, lock, pins, canary, retirement | Complete | `prompts.test.ts`; CI checks the lock only grows | — |
| F17 | Output checks with one repair (exercise 5) | Complete | `output-checks`, `prompt-runner` tests; 0 of 360 invalid outputs returned | — |
| F18 | Tenant keys: hashed, scoped, rate-limited, revocable | Complete | `keys-store`, `security-gateway` tests; revoked within 5.000 s | — |
| F19 | Redaction of personal data before any provider | Complete | `redact`, `security-gateway`, `adversarial` tests; 0 of 34 forms reach a provider; 23 ms worst case on 200,000 characters | — |
| F20 | Egress allowlist | Complete | `security-parts`, `security-gateway` tests | — |
| F21 | Logs and traces without content | Complete | Last test in `security-gateway`: 0 log lines with content | — |
| F22 | OpenTelemetry traces and metrics, the SLI in the gateway | Complete | `telemetry.test.ts`; 150 of 150 cost rows to their trace; 152 of 152 counted | — |
| F23 | Local Grafana dashboard | Complete | `observability/dashboards/failoverlm.json`; confirmed on Prometheus 3.16 (Stop 15) | — |
| F24 | **SLO document (exercise 7)** | **Pending** | `docs/slo.md` has headings only; 2 tests to-do in `slo-doc.test.ts` | Written as given (decided 14 Dec) |
| F25 | **Burn-rate alerts** (v1, decided 14 Dec) | **Pending** | Not built (ADR 0007): they follow from the SLO | Alert rules from the SLO and a test that fires them |

## Measured against targets

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| M1 | Reliability targets (7 rows) | Complete | All met; dated records from 10 Dec | — |
| M2 | Cost and budget targets (5 rows) | Awaiting merge (verified on the branch, 14 Dec) | 5 of 5 met on exercise 4's code, in each of three runs: 0% stuck, $0 over the cap, 0 of 50 after it, 0 of 300 charged twice, 100% attributed; [record](docs/measurements/2026-12-14-money-exercise-4.md) | Harshan's review, the merge, a rerun on `main` |
| M3 | Security targets (5 rows) | Complete | All met, 14 Dec record | — |
| M4 | Latency the gateway adds, alone and under load | In progress | Met in the 9 Dec record (+7.9 / +10.4 ms first token with telemetry). The checkpoint changes came after it; a 14 Dec rerun gave +2.1 / +4.0 ms but isn't recorded in NUMBERS. Under load: 10-token answers, budgets, keys and telemetry off | Rerun both rows and record them |
| M5 | Quality and evaluation targets (5 rows) | Complete | All met: 3 task types, 0 of 360 invalid, 3 of 3 compared, 150 recorded, the chart | — |
| M6 | Observability targets (2 rows) | Complete | 150 of 150, 152 of 152 | — |
| M7 | Test suite green in CI | Complete | CI green on main (PR #19 merge, 14 Dec): 578 tests, 565 pass, 0 fail. This branch, locally with the stores up: 585, 582 pass, 0 fail, 0 skipped, 3 to-do | CI on this branch's pull request |
| M8 | Every exercise spec passing | In progress | 3 to-do left: 2 for exercise 7, 1 for the Gemini recording (exercise 4's 10 pass) | F24, F4 |
| M9 | Checked against real providers | In progress | Ollama (joins, evals, telemetry) and OpenRouter (one recording); Gemini **Not Verified**. Outages are measured against the fake only | Gemini recording |

## Documentation

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| D1 | `NUMBERS.md`, every row dated | Complete | 26 targets, 25 met | Keep current |
| D2 | Study handbook (`npm run handbook`) | Complete | 50 pages, rebuilt 14 Dec with exercise 4 (progress counts this checklist) | Rebuild after each change |
| D3 | `README.md` accurate, with the final numbers | In progress | Corrected 14 Dec: build status per slice with its PRs; the router and fallback lines now say what v1 does (named chains the caller picks; an honest error, not a degraded answer); disguised redaction; links to this file, DECISIONS and FAILURES. Latency numbers are still the 9 Dec ones | Final numbers after exercises 4 and 7 and the latency rerun |
| D4 | `docs/architecture.md` current | In progress | Refreshed 14 Dec: the router as built, the 20% margin, the hourly offline allowance, a 400 skipping its dialect, refusals, the root span, key order, disguised redaction, today's failure-table numbers; what isn't built yet is named | Update when exercises 4 and 7 land |
| D5 | Decision records accepted | In progress | 2 of 8 accepted. From 14 Dec an ADR is accepted on evidence plus Harshan's approval: 0003 to 0006 are ready now (0004 with exercise 4); 0007 after F24 and F25, 0008 after F4. Status lines and the index updated to that rule 14 Dec | Harshan approves each |
| D6 | `COMPLETION_CHECKLIST.md` (this file) | Pending | Written 14 Dec, not yet merged | Merge, then keep it current |
| D7 | `DECISIONS.md`: every decision in one place | Pending | Written 14 Dec, not yet merged | Merge |
| D8 | `FAILURES.md`: what failed, how it was found, what fixed it | Pending | Written 14 Dec, not yet merged | Merge |

## Release

| # | Requirement | Status | Evidence | Next |
|---|---|---|---|---|
| R1 | Open-source licence | Complete | `LICENSE`, Apache-2.0 | — |
| R2 | `.env.example`; no secret in any merged change | Complete | GitGuardian passes on every pull request | — |
| R3 | Secret and attribution scan of the whole history | Pending | **Not Verified** before it's run | Run before going public |
| R4 | End-to-end check from a fresh clone | Pending | — | Clone, `npm ci`, stores up, gateway, real requests on Ollama, OpenRouter and Gemini, rows, traces |
| R5 | Repo public | Pending | Private | Harshan, on release day |
| R6 | Ship post (decided 14 Dec: one post, kickoff and midpoint folded in, public the same day) | Pending | — | Harshan writes it |
| R7 | v1 frozen: tag, release notes, final architecture, test results, limitations | Pending | — | After everything above |

## Needs Harshan

| What | Unblocks |
|---|---|
| Review exercise 4 (the scripts, the rebuild fix, the tests, the numbers) and approve its merge | F14, F15, M2 official; ADR 0004 |
| A free Gemini API key (AI Studio, synthetic text only) | F4, M8, M9, ADR 0008, R4 |
| Approve ADRs 0003 to 0006 now; 0007 and 0008 when their items close | D5 |
| Approve each pull request, and say "push" | Every merge |
| Make the repo public and post the ship post on release day | R5, R6 |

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

## Changes to this checklist

- **14 Dec 2026 (exercise 4):** F14, F15 and M2 verified on the exercise 4 branch, with evidence,
  and marked awaiting merge (a status added for this); M8 in progress (3 to-do left). Official stays
  29 of 49 (59%) until the merge and a rerun on `main`.
- **14 Dec 2026 (later):** Harshan's decisions: exercise 4's Lua written for him, which he reviews
  (F14); explain-backs after v1; release checks before going public. D2 to D5 evidence updated after
  the docs corrections; no status changed.
- **14 Dec 2026:** first version, from the audit. Posts reduced to one (R6) and burn-rate alerts
  added to v1 (F25), both by Harshan's call the same day. F15's open double count found in the
  checkpoint 2 notes after the audit.
