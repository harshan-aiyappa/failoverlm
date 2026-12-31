# Decisions

Every decision FailoverLM v1 rests on, in one place. The reasoning lives in the decision records
([`docs/decisions/`](docs/decisions/)) and the design notes ([`docs/learn/`](docs/learn/)); this
page is the index, with the date each call was made.

## Decision records

An ADR is accepted when what it decides is built, tested and measured, and Harshan approves it
(rule from 14 Dec 2026; before that, acceptance also waited on an explain-back).

| ADR | Decides | Status (14 Dec 2026) | What it waits on |
|---|---|---|---|
| [0001](docs/decisions/0001-language-and-runtime.md) | TypeScript on Node 24: a library plus a thin service, adapters by hand | Accepted, 8 Dec | — |
| [0002](docs/decisions/0002-breaker-state-in-process.md) | Circuit-breaker state in each process | Accepted, 10 Dec | — |
| [0003](docs/decisions/0003-mid-stream-continuation.md) | Continuing a broken answer on another model: prefill, else instruction, schema answers restarted | Accepted, 14 Dec | — |
| [0004](docs/decisions/0004-money.md) | Ledger in Postgres, budgets in Valkey, worst-case holds | Accepted, 14 Dec | — |
| [0005](docs/decisions/0005-prompts-and-checks.md) | Prompts as locked files; output checked before it's returned, one repair | Accepted, 14 Dec | — |
| [0006](docs/decisions/0006-security.md) | Authority from config and keys; personal data redacted; logs without content | Accepted, 14 Dec | — |
| [0007](docs/decisions/0007-observability.md) | OpenTelemetry by hand; the SLI computed in the gateway | Accepted, 14 Dec | — |
| [0008](docs/decisions/0008-provider-dialects.md) | Dialects behind one seam; Gemini as the second | Accepted, 14 Dec | — |

## Gates (8 Dec 2026)

- **G1 language:** TypeScript (ADR 0001).
- **G2 scope:** v1 is the README's scope; routing by difficulty, tools over MCP and the dashboard
  are v1.1. Gateway overhead target p50 ≤ 15 ms, p95 ≤ 40 ms (stricter than the plan's 80 ms).
  Added targets: the 30-case adversarial set, planted personal data, the cap at 10× volume, the
  clean-join rate.
- **G3 hours:** 6 a week; ship by 31 Jan 2027, hard stop early March 2027.
- **G4 visibility:** changed 14 Dec, below.
- **G5 questions:** per slice.
- **Budget:** 0. One possible purchase ($10 of OpenRouter credits) only if the free limit blocks a
  measurement; not needed so far.

## Checkpoint 1 (10 Dec 2026), 8 calls, built in PR #14

1. Breakers stay in each process (ADR 0002 accepted).
2. Stall target restated as "the token-gap limit + ≤ 50 ms", so it measures the code, not the config.
3. Hold back the unfinished word only when another target could continue; log `firstVisibleMs`
   beside `ttftMs`.
4. A streamed error carries the 502's specific code.
5. Answers with a schema are restarted, never continued.
6. The join cleaner releases text as soon as it can decide (64 characters at most).
7. Retry-After whenever a rest or cool-down end is known, the all-circuits-open 503 included.
8. Reliability numbers get dated records, rerun at full size; one OpenRouter stream recorded.

## Checkpoint 2 (11 Dec 2026), 36 calls, built in PR #16

- **Money:** the offline allowance is per hour · thinking counts inside `max_tokens`; an overrun is
  its own scenario, charged and logged · input margin 20% · a first-token timeout writes an
  estimated, input-only row · `npm run money:replay` for `ledger_write_failed` lines · reasoning
  tokens filled, the cached column dropped · a price id is fixed to its numbers · no reconciliation
  in v1.
- **Prompts:** CI checks the lock only grows · line endings normalised before hashing · `"""` in a
  value escaped and flagged · `retiredPrompts` (410) · the canary per caller.
- **Output checks:** a refusal is the answer; `onRefusal: "next"` per route · an unknown OpenAI
  finish reason fails over · rule values checked against the schema · one word definition · the
  502 keeps quoting the output.
- **Security:** failed keys limited per client address; the key cache evicts its oldest entry · the
  rate taken right after the key · a 404 names only the key's routes · feature caps are accident
  limits · checks see placeholders, values restored after · no open host without keys · IPv6
  metadata forms refused · `bearer` in any case.
- **Observability:** the root span ends after the handler · a key for an unbudgeted tenant is a bad
  request, listed at startup · no new panels until the SLO picks them.
- **Evaluation:** evaluate on every model a route can serve before a pin moves · 20 held-out tickets,
  7 with synthetic personal data · the judge reads rules from the prompt file · sampling live
  answers is v1.1.
- **Dialects:** Gemini's bad-key 400 acts as a 401 · a 400 skips the rest of its dialect, not the
  route · one real Gemini stream from a free key.
- **Thinking:** a sign of life for both timers, the deadline still bounds it · the hold stays
  `max_tokens`.
- **Pins:** none move. **Labels:** t04 and t06 relabelled neutral.

## Exercises

| # | Exercise | How it landed | Decided |
|---|---|---|---|
| 1 | Stream parser | Written with guidance (S1) | 8 Dec |
| 2 | Circuit breaker | Written with guidance (S2) | 8 Dec |
| 3 | Join cleaner | Given, PR #15 | 10 Dec |
| 4 | Crash-safe holds in Lua | Given, 14 Dec (contract and spec: PR #18); Harshan reviews | 11 and 14 Dec |
| 5 | Output-check pipeline | Given, PR #17 | 11 Dec |
| 6 | First 10 adversarial cases | Given, PR #19 | 14 Dec |
| 7 | The SLO document, with the burn-rate alerts | Given, PR #21 | 14 Dec |

Calls inside the exercises:

- **Exercise 4 (11 Dec):** per scope a sorted set `:exp` (hold id → expiry) and a hash `:amt` (hold
  id → amount, or a settled marker kept for the day); every expired hold swept before the check;
  the day's expiry passed in and set on every key; a hold is expired once its expiry < now; settle
  releases the stored amount, never the caller's.
- **Exercise 4 (14 Dec, as built):** read every scope, check every cap, then write · the sweep is
  written even when the reserve is refused · settle decides per scope (open, settled, unknown) and
  returns 1 if any scope counted · `held` never below 0 · times enter commands as the caller's
  strings · the rebuild marks what it counts, from one ledger statement, ids sent in pieces of
  2,000 with the spend set by the last · a rebuild race that loses a settle stays (a second run
  restores it) · clocks between instances must agree well within `holdGraceMs`.
- **Exercise 5 (11 Dec):** the cheap fix takes the outermost braces and fails closed · no separate
  fence step · whitespace around clean JSON isn't a fix · a rule whose condition field is missing
  doesn't apply; a missing value it requires breaks it.
- **Exercise 6 (14 Dec):** redaction searches a folded view (NFKC, invisible characters removed),
  mapped back to the typed characters · dots and line breaks count only between the digit groups
  people write · spelled-out and internationalised addresses are found; over-redacting "look at
  google dot com" is accepted · every pattern bounded, so cost is linear · the suspicious-input
  flags stay as they are (detection only, overfit).
- **Exercise 7 (14 Dec):** a caller that leaves before any of its answer arrives is `abandoned`,
  and bad; leaving mid-answer stays `client_closed`, excluded; the line is "nothing had reached the
  caller", not a time limit · SLO 99.5% of requests good over a rolling 30 days, budget 0.5% · three
  multi-window burn-rate alerts: 14.4× over 1 h and 5 min (page), 6× over 6 h and 30 min (page), 1×
  over 3 days and 6 h (ticket) · fallback rate and spend watched on panels, not alerted · no new
  panels; six existing ones named for on-call · the alerts tested with promtool on synthetic traffic
  in the test suite, CI included (no Docker in CI is a failure, not a skip) · the overhead harness measures a route with a fallback too.

## 14 Dec 2026 (after the completion audit)

- **Completion first:** FailoverLM v1 is finished and verified before any other project starts;
  study and interview preparation come after.
- **Burn-rate alerts are v1,** not v1.1.
- **ADRs are accepted on evidence plus approval;** explain-backs move to the study phase.
- **One ship post, and the repo goes public the same day.** The kickoff and midpoint posts are
  folded into it (G4 was "public at the kickoff post").
- **Exercise 4's Lua is given** (written for Harshan, who reviews the code and its numbers), the
  opposite of the morning's call that he'd write it. Its explain-back moves to the study phase.
- **Gemini through Google AI Studio's free key (option A),** not through OpenRouter: OpenRouter speaks
  the OpenAI dialect and would never run the native adapter. The adapter and its acceptance criteria
  stay as they are. Done the same day: [record](docs/measurements/2026-12-14-gemini.md).
- **Gemini's first-token limit:** 60 s for the Gemini provider and a 120 s deadline for `gemini-free`,
  in the example config only (free-tier first bytes came after 31 to 42 s). The defaults stay 10 s per
  provider and 60 s per route.
- **Release order:** every technical, security and release check first (a full-history secret and
  attribution scan, a fresh-clone check, the v1 tag, release notes and limitations); the repo goes
  public only on Harshan's final approval.

## 15 Dec 2026 (three fixes approved for v1)

All three are built, tested and merged: PR #32 on 21 Dec (cbb9f63), green in CI on `main` with the stores
required (649 of 649).

- **Split numbers are redacted in v1.** A card, Aadhaar or phone number broken across a line, spaced widely
  or with another number beside it is replaced like any other. The kinds and checksums stay the same.
  Accepted cost: two plain numbers that meet at a wrapped line can be taken for one, and come back on
  restore ([record](docs/measurements/2026-12-15-redaction-split-numbers.md), ADR 0006 amendment 11).
- **Older claims outside the README are corrected in v1,** in the active documents only. Dated records
  and walkthrough findings stay as written.
- **A 429 rests what it limits.** OpenRouter passing on one model's upstream limit rests that model; its
  own limit, and any 429 that doesn't say, still rests the account
  ([record](docs/measurements/2026-12-15-rate-limits.md), ADR 0008 decision 2a).
- **Gemini's wait is read from the body too.** With a header and a body, the longer wait is used, because
  each means "at least this long". The 1 s to 10 min limits and the 30 s default stay (ADR 0008 decision 2b).

## 21 Dec 2026 (log field names)

Merged in PR #34 on 21 Dec (2eedff4), green in CI on `main` with the stores required (653 of 653).

- **The logger owns `ts` and `event`.** A field can't take either name: the type refuses it, and
  `jsonLogger` writes both first and lets nothing replace them, so a spread of a wider object can't either.
  A failed settle's own field is now `step` (`settle` or `release`). Renaming the field alone would have
  fixed this line and left the next one open (FAILURES.md).

## 22 Dec 2026 (release day)

- **R4 counts on `gemini-flash-lite-latest`** (Harshan). The criterion names no model. On the fresh-clone check
  the lite model answered through the native adapter, and `gemini-flash-latest` answered 0 of 14 calls
  ([record](docs/measurements/2026-12-21-fresh-clone.md)). 45 of 49 stands.
- **The Gemini example uses `gemini-flash-lite-latest`** (Harshan), so the README's Gemini command runs the
  model that answered. `test/config.test.ts` pins it, and the shipped example answered through the gateway on
  release day ([record](docs/measurements/2026-12-22-gemini-example.md)). No NUMBERS row uses Gemini, so no number moves.

## 29 Dec 2026 (v1.1 scope and design)

- **v1.1 has three parts** (Harshan): the console, routing by task difficulty, and tools over MCP. The three
  console pages that need gateway operator endpoints (request log, key management, budget balance) ship as known
  gaps; the endpoint proposal waits past v1.1.
- **The Overview gets a Words / Values toggle** (Harshan); the other five open console choices stay as they are.
- **All 16 design decisions for parts 2 and 3, as proposed** (Harshan). The reasoning is in
  [`docs/design/v1.1-difficulty-and-mcp.md`](docs/design/v1.1-difficulty-and-mcp.md), §9 of each part; ADRs 0010
  and 0011 will record them.
  - Difficulty: (1) kNN scorer with the heuristic as fallback; (2) two tiers; (3) an exact-answer eval set, no
    judge; (4) no OpenRouter credit, hosted models on a labelled sample only; (5) target 95% of all-strong's
    quality at no more than 50% strong; (6) caller override off, per key when on; (7) skip-then-402, never a silent
    downgrade to fast; (8) the repair escalates to strong; (9) a key reaches the tiers only through the tiered route.
  - MCP: (10) the gateway's own tools now, tool calls inside chat in v1.2; (11) the official SDK v2, not
    hand-written JSON-RPC; (12) tenant keys as bearer tokens, OAuth later; (13) `list_routes`, `budget_status`,
    `ask`, `prompt.<id>`, with `cost_report` later; (14) `ask` not streamed; (15) Streamable HTTP plus a stdio
    bridge; (16) difficulty routing is built first.
- **ADR 0010 decisions 10 and 11 approved** (Harshan), from what slice D0 measured. (10) A target may set
  `reasoning` (`none`, `low`, `medium`, `high`), sent as `reasoning_effort`, because thinking counts inside
  `max_tokens` and a prompt's small cap was spent on thinking alone. (11) A local embedder only, warmed at
  startup and kept loaded; a multilingual one measured in D2; non-English text scored by the heuristic until
  then. Decision 10 was first written as also making reasoning chunks a sign of life; the parser has done that
  since checkpoint 2, so the record was corrected the same day.
- **ADR 0011 approved** (Harshan): decisions 1 to 9 as written. Decision 10 (design decision 16, "difficulty
  routing is built first") changed on approval: slice M1 starts now, alongside the difficulty slices. D1 had
  already built the tiered route, so `list_routes` shows tiers from the start, and the per-tier measurement runs
  for hours with nothing else to do on that side. M1 was built the same day; the choices it made inside the
  decisions are in the ADR's "What M1 built": MCP off unless the config has an `"mcp"` block, a separate MCP rate
  per key (60 a minute by default), browser origins on an allow list, a tool list per key (`--tools`), 2025-era
  clients refused, and every MCP method but `tools/call` excluded from the SLI.
- **M2 built the same day** (`ask`, ledger `via`, cancellation by closing the connection, attempt spans under
  `POST /mcp`; ADR 0011, "What M2 built"). A caller's `traceparent` in `_meta` is recorded as a span link, not as
  the parent, to keep ADR 0007 decision 9 (incoming traceparents aren't trusted); Harshan chose to keep the link.
- **M3 built the same day** (ADR 0011, "What M3 built"): `prompt.<id>` tools over the prompt runner, the stdio
  bridge, and `authorizeToolCall` on the call path as Harshan's exercise (a placeholder until then; the tools keep
  their own checks, so nothing is weaker). Choices inside the decisions: a prompt becomes a tool only if all its
  released versions share one shape (one tool, one definition), drafts never; the pinned prompts by default; a
  pinned prompt that can't be a tool is logged and left out rather than stopping the gateway; the exercise takes
  the caller rather than the key, so keys-off still has a payer.
- **D0's per-tier table and the heuristic's curve recorded** (ADR 0010, "What D0 measured"). Strong (`qwen3:8b`,
  thinking on) 92% against fast (`mistral`) 56%, at 7× the tokens; nothing right only on fast. The heuristic at
  0.5 misses decision 5's target on held out (83% of all-strong's, half on strong) and sends no ticket to strong.
  Qwen3 with `reasoning: "none"` answers every ticket inside a 150-token cap but loses 10 tickets to thinking-on.
  No decision taken: the threshold, a thinking-off tier and decision 5's target are open for Harshan.
- **v1.1 closed with the heuristic scorer** (Harshan, 30 Dec 2026; ADR 0010, "Scope for v1.1"). The threshold
  stays 0.5, no thinking-off tier, decision 5's target stays and isn't met. kNN with its embedder, the repair
  on strong and the scorer's adversarial cases move to v1.2. M4 is checked with the SDK v2 client only.
- **v1.1's open points closed** (31 Dec 2026). Harshan parked `authorizeToolCall`, to write later, and asked for the
  rest to be decided so the release isn't held up. v1.1 ships with its placeholder: the key's tool list, the schemas
  and the chat path hold every adversarial case without it, so it's a cleaner design still to come, not an open door.
  The reset after a long answer ships as a known limit (the backup still answers; the wait is the first-token
  limit) and is the first fix of v1.2, because a change to the HTTP client this late would mean measuring failover
  again. `/mcp` stays on 2026-07-28 only: a second handshake is a second surface to test, and nobody has asked for it.
