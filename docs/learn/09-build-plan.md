# 09 · The build plan

The last teaching note. It turns lessons 1–8 into slices that each run end to end, get measured,
and land in `NUMBERS.md`, plus the decisions that must close before the first line of code.

## Gates before any code

| Gate | Decision | Recommendation |
|---|---|---|
| **G1 · Language** | ADR 0001: TypeScript or Python | **TypeScript, a library plus a thin HTTP service.** Mid-stream failover needs direct control of the stream (lessons 2 and 4); the first real user (my Next.js site) imports it without a network hop; it's my strongest stack, and the hard part gets *built*, not wrapped. Python-only tools (Presidio for names) can run as a sidecar later; v1 redaction uses patterns |
| **G2 · One plan** | The project catalogue, the career plan and this repo disagree on stack, providers, scope and targets | Settle them in one sitting and update all three (table below) |
| **G3 · Hours** | Hours per week for FailoverLM | My call. The calendar is written from this number |
| **G4 · Visibility** | Make the repo public at the kickoff post? | **Yes.** Every file so far is public-safe and scanned, and a kickoff post should link to the repo |
| **G5 · Questions** | Answers to the lesson questions | Per slice, not all at once: each slice opens with its lesson's questions |

**Decided 8 Dec 2026:** G1 TypeScript (ADR 0001 accepted) · G2 as proposed below · G3 6 hours a
week · G4 public at the kickoff post · G5 per slice.

**Changed 8 Dec 2026:** from S1, each slice's lesson questions *close* the slice instead of opening it, so
they're answered after building the code they're about. S1 closes with the Lesson 1 and 2 questions.
Licence: Apache 2.0.

**Changed 9 Dec 2026:** build first, learn after. The learning moves to two checkpoints: after S3
(before the midpoint post) I go through S0–S3 file by file, my code and everything around it, and
answer the Lesson 1–4 questions; after S8 (before the ship post) the same for S4–S8. The exercises
stay mine and are written during the build. A slice is *built* when its code, tests and numbers are
in, and *closed* at its checkpoint.

**Budget (8 Dec 2026): 0.** Everything in v1 runs on open-source tools and free tiers. One purchase is on
the table, decided when it's needed, not before: **$10 of OpenRouter credits, one-off**. It lifts the
free-model limit from 50 to 1,000 requests a day (the credits themselves aren't spent on free models), and
would later cover a small, capped test of a paid provider. Trigger: the 50-a-day limit blocks S2's
real-provider tests or S7's 100+ recorded requests.

### G2: reconciling the plan

| Topic | Catalogue and career plan (Nov) | This repo (Dec) | Proposal |
|---|---|---|---|
| Stack | FastAPI on LiteLLM | TypeScript (ADR 0001, proposed) | Whatever G1 decides; update the catalogue |
| Providers | 3 hosted + 1 local | OpenRouter free + Ollama | v1: OpenRouter free + Ollama + the fake provider, plus one more free hosted API with its own dialect (which free tiers exist is checked at the time). Paid providers later |
| Scope | Also tools over MCP, routing by difficulty (fast vs reasoning models), a Next.js dashboard | v1 without them | **v1** = this README's scope. **v1.1** = routing by difficulty, MCP tools, and the dashboard (built to the front-end standard) |
| Gateway overhead | p95 ≤ 80 ms | p50 ≤ 15 ms, p95 ≤ 40 ms (proposed) | Adopt the stricter 40 ms with a dated note; the 0.2 ms budget reserve (Lesson 5) says it's realistic |
| Missing targets | 30-case adversarial set; planted email redacted; cap holds at 10× volume | Not in `NUMBERS.md` | Add all three, plus the clean-join rate (Lesson 4) |

## The slices

Each slice: a branch → a pull request → reviewed and merged → `NUMBERS.md` updated with what was
measured. Each one opens with the concept recap and its questions, and closes with
"what I can now explain".

| # | Slice | My exercise | The rest of the slice | Measured in `NUMBERS.md` |
|---|---|---|---|---|
| **S0** | Skeleton: repo layout, lint, tests, CI, `.env.example`, **the fake provider** (streams, stalls, errors, keep-alives, a missing terminal event, 429 with `Retry-After`; records every request it receives) | — | The skeleton and the fake provider | — |
| **S1** | One call end to end: an OpenAI-compatible streaming endpoint, OpenRouter and Ollama adapters, normalised events, the terminal-event rule, exact or estimated usage, a basic trace | **Stream parser** (exercise 1) | API layer, adapter plumbing | Gateway overhead p50 / p95 |
| **S2** | Before the first token: routes from config, three timers, error classes, retry rules, the chain | **Circuit breaker** (exercise 2) | Router, chain, timers | Failed requests when the primary dies before the first token; calls to an open circuit |
| **S3** | **Mid-stream failover:** detection, prefill or instruction continuation, holding back the unfinished word, `failover` events | **Join cleaner** (exercise 3) | Continuation flow, caller protocol | Failed requests mid-stream; stall-detection time; clean-join rate |
| **S4** | Money: Postgres ledger, Redis budgets with expiring holds, shadow cost, 402 `budget_exhausted` | **Crash-safe holds in Lua** (exercise 4) | Ledger schema, settle flow, rebuild from the ledger | Double charges; requests after the budget runs out; overspend; rows fully attributed |
| **S5** | Prompts and checks: the registry, the check pipeline, one repair, three task types, version comparison | **Output-check pipeline** (exercise 5) | Registry loader, test sets | Task types; prompt v1 vs v2 compared |
| **S6** | Security: tenant keys, the redaction hook, the egress allowlist, metadata-only logs, the adversarial test | **First 10 adversarial cases** (exercise 6) | Keys, redaction, the other 20 cases | Adversarial set 30/30; planted personal data reaching a provider: 0 |
| **S7** | Observability and evaluation: OpenTelemetry spans and metrics, a local Grafana, 100+ recorded requests, the cost-versus-quality chart | **`docs/slo.md`** (exercise 7) | Instrumentation, dashboards, the chart | Every remaining row |
| **S8** | Ship: README with real numbers, final architecture, ADRs, interview Q&A, the LinkedIn post | The post and the interview answers | README, architecture and ADR updates | — |

**Why this order:** the fake provider comes first because every reliability number is measured
through it. The hard part (S3) lands in the middle, once the stream and the chain exist to build
it on, and early enough to fix if it goes badly. Money (S4) follows S3 because mid-stream
accounting is where double charges hide.

**LinkedIn:** a kickoff post at S0 (the problem and the targets), a midpoint post after S3 (the
hard part, with its measured numbers), a ship post after S8.

## Effort

My hours by slice: S1 3–4 · S2 3 · S3 4–5 · S4 3–4 · S5 3 · S6 2–3 · S7 2–3 · S8 4, plus about an
hour of review per slice. That's roughly **30–35 hours.** At 6 hours a week, about six weeks, so
shipping in late January 2027.

### Calendar (6 hours a week, set 8 Dec 2026)

| Week | Slices | Milestone |
|---|---|---|
| 8–13 Dec | S0 review; Lesson 1–2 questions; start S1 | Kickoff post, repo public |
| 14–20 Dec | S1, start S2 | |
| 21–27 Dec | S2, start S3 | Holiday week: may slip |
| 28 Dec – 3 Jan | S3 | Midpoint post (the hard part, measured) |
| 4–10 Jan | S4, start S5 | |
| 11–17 Jan | S5, S6 | |
| 18–24 Jan | S7, start S8 | |
| 25–31 Jan | S8 | **Ship by Sun 31 Jan 2027**; ship post |

Six weeks of work in eight calendar weeks: two weeks of slack for the holidays. The overrun rule in
the career plan (50% over the window → cut to the gate and ship) puts the hard stop at **early
March 2027**.

## Rules during the build

- Personal account and identity.
- No push or merge without my word.
- Measured numbers only; an empty cell beats a guessed one.
- A slice isn't closed until its `NUMBERS.md` rows are filled in, its tests pass, and I can explain it (at its checkpoint).

## The pitch, once it ships

> "FailoverLM is an LLM gateway. Before the first token it retries in one layer only, shares the
> caller's deadline, and trips a circuit breaker per model. After the first token it continues a
> dying stream on another model, using prefill where the model allows it, and I measured how clean
> the joins are. Budgets reserve the worst case before calling, and a 10% crash rate can't leak
> money because holds expire. Routes, budgets and system prompts never depend on model output, and
> an adversarial test set proves it. All of it was measured against a fake provider that fails on
> command, and the numbers are in the README."
