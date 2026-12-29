# FailoverLM: current status report

**Audit date:** 22 Dec 2026, 15:40–16:20 IST.
**Updated:** 22 Dec 2026, 16:20–16:55 IST, after the command-palette fix and the browser-test pass.
**Updated again:** 22 Dec 2026, 17:00–18:57 IST, after the P1 remediation (`FAILOVERLM_E2E_QA_REPORT.md` §16) and its cross-browser and production-build checks.
**Updated:** 23 Dec 2026, 11:40–12:30 IST, after the four real-backend tests (QA report §17).
**Updated:** 28 Dec 2026, after the first three batches of P2 and P3 fixes (QA report §18): the open findings, the feature table, the risks and the test counts.
**Updated:** 28 Dec 2026, after the fourth batch (charts, QA report §18.5): the open findings, the risks and the test counts.
**Updated:** 28 Dec 2026, after the fifth batch (motion and performance, QA report §18.6): the open findings, the risks, the test counts and the load numbers.
**Updated:** 28 Dec 2026, after the bento Overview (F-28, QA report §19): the feature table, the pending tasks, the test counts and the next steps.
**Updated:** 29 Dec 2026, after Harshan's scope decisions, the commit rewrite (F-25) and the second review round (QA report §20): the scope, the commits, the feature table, the reviews, the pending tasks, the risks, the test counts and the next steps.
**Updated:** 29 Dec 2026, after a check against real providers (`docs/measurements/2026-12-29-live-providers.md`): §5.2.

**Method.** Every fact below was checked for the audit or for the update, not copied from an earlier report:
- `git` on the repository and its worktrees;
- the GitHub API (`gh`, read-only) and `git ls-remote`;
- the CI logs;
- fresh test runs, a production build, and scripted browser runs against the running console.

Where something comes only from an earlier record, it says so.

**What changed since the audit:**
- The 42 uncommitted paths were committed locally as c1394c4.
- The command palette and the five other failing browser tests were fixed, and `FAILOVERLM_E2E_QA_REPORT.md` was written: 5d1c344.
- **All 13 P1 review findings were fixed and verified**, each with a regression test and before and after numbers. The console also has a Content-Security-Policy, a CI job (not yet run on GitHub), and its first Firefox and WebKit runs. Those runs found two more bugs, and a review of the change found a third; all three are fixed. All of it is in the commit that adds this update.
- **23 Dec: the four real-backend tests pass** (F-09, F-10, F-11, F-19): keys switched on, gateway and Prometheus outages, budget exhaustion and a breaker trip, each through the console against the real gateway. They found 4 bugs, all fixed with tests (QA report §17): Budgets counted skipped attempts as refused requests, and three wording bugs in the playground's refusals and the outage states.
- **29 Dec:** Harshan set v1.1's scope: all three parts (this console, routing by task difficulty, and tools over MCP), with the blocked console pages shipping as known gaps. The branch was rewritten so no commit names a local tool file (F-25). The three UI reviews were held again; their 35 new findings, and BUG-27 from the full run, are fixed (QA report §20).
- **29 Dec, real providers:** five requests through the release gateway to Ollama, Gemini and OpenRouter all got full answers. Gemini answered directly. OpenRouter's free models gave two 429s and an empty answer, and a made-up key got a 401; each time the next target took over before the first token ([record](docs/measurements/2026-12-29-live-providers.md)).
- Nothing was pushed, merged, tagged or deployed. No GitHub setting changed.

---

## 1. Executive summary

- **v1.0.0 is released, tagged and public.**
  - The checklist stands at 48 of 49. The one open item is R6, the ship post, which Harshan parked.
  - `main` is at deb7141, and CI is green on it: 653 of 653 tests, 0 skipped.
  - The tag `v1.0.0` points at 1720599, which is in `main`. Re-checked at the update: unchanged.
- **v1.0.0 maintenance has barely started.**
  - The closing PR (#42) is merged.
  - On a public repo, secret scanning, push protection, Dependabot alerts and a branch rule on `main` are all still **off**.
  - 39 merged branches are still on GitHub.
- **v1.1 is three parts (Harshan, 29 Dec):** the console, routing by task difficulty, and tools over MCP.
  - **Part 1, the console: built, reviewed twice, every review finding fixed; not merged.**
    - All 10 pages exist, and the production build passes. 8 pages read live data, and their numbers match Prometheus exactly.
    - The Request log, the key list and Budgets' balance have no gateway endpoint. They ship as known gaps (Harshan's call), with labelled fixtures when `FAILOVERLM_CONSOLE_FIXTURES=1`.
  - **Fixed since the audit:**
    - the command-palette crash and the five other failing tests;
    - **all 13 P1 findings from the three UI role reviews**, each with before and after numbers and a regression test (QA report §16);
    - a nonce-based Content-Security-Policy;
    - three bugs found by the first Firefox and WebKit runs and by reviewing the change (QA report §16.6);
    - all 58 P2 and P3 findings, in five batches, each with a regression test that failed on the code before it (QA report §18);
    - BUG-19 to BUG-22, found in the chart and motion batches;
    - **the second review round** (29 Dec): the three reviews, held again on the whole console, found 35 new findings (2 P1, 10 P2, 23 P3). All are fixed, each with a regression test that fails on the code before it (QA report §20);
    - BUG-23 (Settings' column widths) and BUG-27 (Disarm didn't cancel an armed break, found by the full run).
  - **Open for part 1:**
    - ADR 0009 is still Proposed (F-13);
    - the product owner's walkthrough (F-21);
    - the console's CI job has never run on GitHub: it needs a push;
    - six data gaps need gateway endpoints; with the pages shipping as gaps, they wait past v1.1 (F-14, F-27).
  - **Parts 2 and 3: designed, not built.** One design draft covers both, with 16 open decisions and a recommended default for each. About 44 hours of build after the decisions (F-30, F-31).
  - All v1.1 work is committed on the local branch `feature/v1.1-web`. Nothing is pushed.
- **E2E testing:**
  - Playwright, four projects (Chromium desktop, Chromium phone, Firefox, WebKit; 146 tests): **146 of 146** in each of the last three full runs: two on the development server and one on the production build with `CI=1`. 0 skipped, no retries. Earlier in the pass, one intermittent WebKit failure (QA report §16.8).
  - Vitest: **16 files, **82 of 82**, 0 skipped**. Repository root (the v1 gateway's suite, stores required): **653 of 653**, 0 skipped.
  - Scenarios: 79 planned. **69 PASS, 0 FAIL, 6 BLOCKED, 4 NOT TESTED** (23 Dec; was 62 and 11). Every scenario that ran passes; 87% of all planned.
  - Real-backend tests (23 Dec): a breaker trip, budget exhaustion, keys on (12 cases) and three outages all pass through the console (QA report §17).
  - After the real-backend fixes (23 Dec): Playwright, four projects, **146 of 146**; Vitest **90 of 90** in 17 files; typecheck, lint and the production build clean (QA report §17.5).
  - After the third P2 and P3 batch (28 Dec): Playwright, four projects, **245 of 245** (8.9 min, development server); Vitest **123 of 123** in 21 files; typecheck and lint clean (QA report §18.4).
  - After the fourth (charts, 28 Dec): Playwright, four projects, **260 of 260** (9.8 min, development server); Vitest **145 of 145** in 23 files; typecheck and lint clean (QA report §18.5).
  - After the fifth (motion and performance, 28 Dec): Playwright, four projects, **269 of 269** (9.4 min, development server; one intermittent Firefox wait in the first run, QA report §18.6); Vitest **158 of 158** in 27 files; typecheck and lint clean. Load numbers on the production build: 3 to 9 KB less JS on every page but Budgets, 43 KB less on the Playground, the first chart sooner on the four chart pages, idle compositing on Overview 31% lower (QA report §18.6).
  - After the bento Overview (F-28, 28 Dec): Playwright, four projects, **290 of 290** (10.2 min, development server); Vitest **179 of 179** in 28 files; typecheck and lint clean. Its pre-ship review by the three UI roles found 1 P1 and 13 distinct P2s; all are fixed, three P2s partly, with the rest left to the product owner (QA report §19).
  - After the second review round (29 Dec): Playwright, four projects, **368 of 368 (11.7 min)** on the development server and **368 of 368 (10.1 min)** on the production build with `CI=1`; Vitest **179 of 179** in 28 files; typecheck and lint clean (QA report §20.5).
- **`FAILOVERLM_E2E_QA_REPORT.md`** is updated: §16 has the before and after of every P1, the cross-browser runs and the stability record; §17 has the real-backend tests; §18 has the P2 and P3 batches, with a tracker; §19 the bento Overview; §20 the second review round.

| Area | Done | How it's counted (§9) |
|---|---|---|
| v1.0.0 release closure | **98%** | 48 of 49 checklist items |
| v1.0.0 maintenance | **20%** | 1 of 5 post-release items |
| v1.1 part 1, the console | **73%** | 15 features, half credit for in progress. The 3 BLOCKED pages ship as known gaps (Harshan, 29 Dec), so every review finding is fixed and what's left waits on gateway work or his decisions |
| v1.1 parts 2 and 3: difficulty routing, MCP tools | **0% built** | Designed: one draft, 16 decisions open, about 44 hours of build after them |
| E2E testing | **100%** | 14 test areas, half credit for areas run with failures. Was 71%. 4 scenarios outside them are still NOT TESTED |
| Documentation and QA reporting | **75%** | 8 documents, half credit for one awaiting decisions. Was 63%: the handbook's console chapter is written |

---

## 2. Verified repository state

### 2.1 GitHub (`harshan-aiyappa/failoverlm`)

Verified at the audit. At the update, `main` and the tag were re-checked with `git ls-remote`, and both were unchanged.

| Item | Verified value |
|---|---|
| Visibility | PUBLIC, not archived |
| Default branch | `main` |
| `main` | deb7141 (Merge PR #42, 22 Dec 2026 15:02 IST) |
| Tags | `v1.0.0` only: annotated, tag object d1c4953, tagger harshan.aiyappa (gmail), points at 1720599 |
| Latest release | "FailoverLM v1.0.0", marked Latest, not draft, not prerelease, published 22 Dec 2026 07:20 UTC, no uploaded files |
| Open pull requests | 0 |
| Merged pull requests (latest 8) | #42 deb7141, #41 1720599, #40 8b077c9, #39 4e304d8, #38 66946fc, #37 580b12b, #36 fc352b6, #35 e061168 |
| Closed without merging | 0 |
| Branches besides `main` | 39. Every one is an ancestor of `main`, so all are merged. `feature/v1.1-web` is not on GitHub |
| Licence | `LICENSE` is Apache-2.0 (201 lines); the GitHub licence API reports `Apache-2.0`; `package.json` says the same |

### 2.2 Local checkouts

| Checkout | Branch | Commit | State |
|---|---|---|---|
| `workspace/failoverlm` (Harshan's) | `feature/exercise-4-lua` | 3824689 (14 Dec, merge of PR #18) | Untracked `.vscode/` only. The branch is local only (not on GitHub). Its tip is already in `main`, 66 commits behind. Not touched |
| The same repo's local `main` | `main` | 0f82a94 (14 Dec) | 63 commits behind `origin/main`. Not touched |
| Worktree `failoverlm-web` (a temporary local worktree) | `feature/v1.1-web` | c3aff1d, plus the commit that adds this update | The v1.1 console. 13 commits ahead of `origin/main` before this update, never pushed |
| Worktree `failoverlm-close` (a temporary local worktree) | `release/v1-close` | 41c1559 | Merged as PR #42; nothing left in it |
| Worktree `failoverlm-day` (a temporary local worktree) | `release/v1-day` | 1d98220 | Merged as PR #41; nothing left in it |

### 2.3 The v1.1 branch in detail

- **Commits, local only.** The author and committer of every one is harshan.aiyappa (gmail). No trailers.

  | Commit | Message |
  |---|---|
  | 14edea9 | `build(web): v1.1 console package, design tokens and UI kit` |
  | edde05b | `feat(web): console pages over the gateway's published interfaces` |
  | 2615a31 | `test(web): console test suites, accessibility fixes and the v1.1 status report` |
  | 450c509 | `fix(web): command palette, error pages, keyboard-scrollable tables and touch sizes; QA report` |
  | daec5d4 | `fix(web): close the 13 P1 review findings; CSP, console CI job, Firefox and WebKit` |
  | 7584c94 | `fix(web): real-backend tests; refused requests counted right, refusal and outage wording` |
  | 31a5cec, ad4fd91, 58ca7c3, 329fd0f, c7fb705 | `fix(web): P2 batch 1` to `batch 5` (structure and accessibility; words; layout; charts; motion and performance) |
  | 6658321 | `feat(web): bento layout for the Overview` |
  | c3aff1d | `docs(handbook): the operator console chapter, and a cover fix for print` |
  | (this update) | The second review round's fixes, BUG-23, BUG-27, QA report §20 and this update |

- **F-25 is done (29 Dec, Harshan's approval).** The first commit's message and two of its code comments named local tool-instruction files. The branch was rebuilt from deb7141: that commit with the wording changed, then every later commit replayed on it, each keeping its author and date. The final tree is identical to the one before (`git diff --quiet` between the old and new heads). The old commits remain only in this machine's reflog. A scan of every commit's message and patch on the branch: 0 matches for the attribution and tool-file patterns.
- **Where the commits live:** the worktree is a temporary local folder, but its commits are stored in the main checkout's repository, so they survive if the folder is cleaned. They exist on this one machine only.
- **Scans, before this update was committed:** gitleaks 8.30.1 on the 45 changed files: no leaks. The attribution, tool-reference, employer-name and local-path patterns: 0 matches in the 990 added lines and in the commit message. No tool-instruction, `.env` or key file staged, and no generated output (build, reports, test results, the handbook's HTML and PDF). The gateway's files are unchanged.
- **The gateway is unchanged:** no file in `src/`, `scripts/`, `config/`, the root test suite, `package*.json` or `docker-compose.yml` differs from `main`, apart from the CI file's `console` job.

---

## 3. v1.0.0 status

### 3.1 Release integrity

| Check | Result | Evidence |
|---|---|---|
| The tag is on `main` | PASS | 1720599 is an ancestor of `origin/main` |
| Changes since the tag | Documents only | `git diff 1720599 origin/main`: 6 files, +197 / −19. Those are `COMPLETION_CHECKLIST.md`, `README.md`, 2 handbook chapters, `docs/handover.md` and the release-day record |
| CI on `main` (deb7141) | PASS | Run 51023121750: success. Log: tests 653, pass 653, fail 0, skipped 0 |
| CI on the tagged commit (1720599) | PASS | Push run on `main`, 22 Dec 07:13 UTC: success |
| CI on the last 4 pull requests | PASS | release/v1-close, release/v1-day, docs/r3-history-scan-2026-12-22, docs/r7-release-v1: all success |
| Post-tag commits are clean | PASS | 848122c, 41c1559 and deb7141: gitleaks no leaks; authors are Harshan (gmail) or GitHub's merge identity; 0 AI trailers |
| Public | PASS | Visibility PUBLIC |

### 3.2 Tracker (R items)

"Verified today" means re-checked for this audit; anything else comes from the record named.

| Item | Status | Verified today |
|---|---|---|
| R1 Licence | Complete | Yes: Apache-2.0, detected by GitHub |
| R2 `.env.example`, no secret merged | Complete | Partly: `.env.example` is on `main`, and the post-tag commits are clean. GitGuardian on every PR comes from the record |
| R3 History scan | Complete | Partly: the commits since the scan (after 1720599) were scanned today and are clean. The full-history scan is from 22 Dec |
| R4 Fresh-clone check | Complete | No: from the 21 Dec record, not re-run |
| R5 Public | Complete | Yes |
| **R6 Ship post** | **Pending: PARKED** by Harshan, 22 Dec | No evidence of a post. Stays parked |
| R7 Tag, notes, architecture, test results, limitations | Complete | Yes: the tag, the release, `RELEASE_NOTES.md` on `main`, and CI at 653 of 653 |

**Release documentation still to do:** none apart from R6. When the post exists, its link goes in the R6 row, and the count becomes 49 of 49.

### 3.3 Maintenance after the release (from `docs/handover.md`)

| Item | Status | Evidence |
|---|---|---|
| Closing PR (R6 parked note) | **DONE** | PR #42 merged, deb7141, CI green |
| Secret scanning and push protection | **PENDING** (needs Harshan's approval) | API: `secret_scanning`, `push_protection`, `validity_checks`: all disabled |
| Dependabot alerts and security updates | **PENDING** (needs approval) | API: "Dependabot alerts are disabled" |
| Branch rule on `main` (PRs only, `check` required, no force push or deletion) | **PENDING** (needs approval) | API: "Branch not protected"; 0 rulesets |
| Old branches (39, all merged) | **PENDING** (Harshan's call) | `git ls-remote` plus an ancestry check on each |
| Private vulnerability reporting / `SECURITY.md` | NOT STARTED (not in the handover) | API: disabled; no `SECURITY.md` at the root |
| Harshan's local `main` (63 behind) | PENDING (his word) | `git rev-list --count main..origin/main` = 63 |

---

## 4. v1.1 frontend status

### 4.1 What the console is

- **Where:** a Next.js 16 app in `web/`, loopback only.
- **What it reads:** only three things.
  - the gateway's HTTP API;
  - Prometheus' HTTP API;
  - the gateway's JSON config, with secrets left out.
- **Missing backend:** where the v1.0.0 gateway has no endpoint, the page says so. With `FAILOVERLM_CONSOLE_FIXTURES=1` it also shows labelled synthetic rows.
- **Decisions:** ADR 0009, still **Proposed**.
- **Gaps:** `docs/console/integration-gaps.md` lists 7. Six need a gateway endpoint; the seventh, writing settings, is out of scope on purpose.

**Status rule used here:** COMPLETED means all of these hold:
- it works against real data for everything the v1.0.0 backend offers;
- its browser tests pass;
- no P1 finding is open against it, whether from a test or from a UI review.

### 4.2 Feature status

| Feature | Status | Evidence | What's missing |
|---|---|---|---|
| Overview | **COMPLETED** | Live: gateway `/health`, Prometheus SLI, request rate, failovers, TTFT, spend. All six tiles equal Prometheus at the same time. Axe passes in light and dark. P1s fixed: the two counters are now "Mid-answer failovers" and "Fallbacks", each defined; chart names written from the data; layout shift 0 at 390 and 1280. **28 Dec: a bento layout** (F-28): the SLI hero with a verdict in words and how requests ended, four tiles, and mid-answer failovers across the width with their reasons. A failed query shows "—" or says so, never a zero. Its pre-ship role review is fixed (QA report §19). **29 Dec:** a Words / Values toggle shows the gateway's own outcome values (Harshan's choice, §19.4 item 1); the chip says "Meets SLO" or "Below SLO" and that it judges this window only | The other §19.4 choices (items 2 to 6) |
| Providers | **COMPLETED** | Live per-provider attempts, TTFT, breaker transitions (Prometheus). Axe passes. Its P1s (toggles, chart names, empty state, layout shift) are fixed. **A real breaker trip shows:** closed → open, the skipped attempts, then half_open → closed (QA report §17.1) | Live breaker state is a gap (`breaker-state`) |
| Models | **COMPLETED** | Targets and prices from the config, equal to the gateway's own parser. Axe passes, no console errors | `/v1/models` is a gap. (Its UX P2, the lead text and the 390 px columns, is fixed: QA report §18.3) |
| Routing and failover | **COMPLETED** | Route chains from the config; failovers by route and reason (Prometheus). Axe passes. The label P1 and the chart and layout P1s are fixed (layout shift 0.289 → 0 at 390). **29 Dec:** failover and fallback are defined on screen; with Prometheus down, each card says so | — (the chart P2s and P3s are fixed, §18.5; the stranded connector at 768 px is fixed: a chain is all in a row or all in a column, §18.4) |
| Request logs | **BLOCKED**; ships as a known gap (Harshan, 29 Dec) | Table, server-side filters and paging, URL state and keyboard scrolling all work, **on fixtures only**. Now drawn in the server's HTML. At 1280 nothing is cut off (P1-6 fixed) | Backend: `GET /v1/admin/attempts` (proposal in `docs/console/gateway-endpoints.md`) |
| Usage and costs | **COMPLETED** | Live spend and tokens by model and route, on the budget basis (shadow price). Spend and tokens equal Prometheus at the same time. Its P1s are fixed | Per-tenant spend is a gap. (The spend wording P2 is fixed: §18.3) |
| Budgets and limits | **BLOCKED**; ships as a known gap (Harshan, 29 Dec) | Caps from the config and refusals from Prometheus are live, checked against a real budget exhaustion: refused requests now equal the gateway's 402s (BUG-15 fixed, QA report §17.2). The rate-limit panel no longer points at fixtures: it explains per-key limits and gives `npm run keys -- list` (P1-3 fixed) | Remaining balance has no endpoint (`budget-balance`; proposal written) |
| API key management | **BLOCKED**; ships as a known gap (Harshan, 29 Dec) | The key, revoke and list command builders work and are tested. Fixture rows no longer offer Revoke (P1-2 fixed). Layout shift 0.428 → 0.019 at 390 | No key-admin endpoint (`key-admin`; proposal written) |
| Failover Playground | **COMPLETED** | **A real failover through the real gateway passes E2E** in Chromium, Firefox and WebKit. On phones and tablets the answer is now on screen and Send scrolls to it (P1-7); the "streaming" badge is 5.71:1 (P1-11). **With keys on**, 12 cases answer or refuse correctly, and each refusal names what to change (QA report §17.3). **29 Dec:** Disarm cancels an armed break (BUG-27); a screen reader hears each run once | — |
| Settings | **COMPLETED** | Theme, **motion** (new), data sources (live status), config summary, environment variable names. Selected options now stand out (P1-4) | Writing settings is out of scope by design. (At 390 px the sources are now cards with the reason in view: §18.4; BUG-23, the table's column widths, fixed: §20) |
| App shell (sidebar, header, breadcrumbs, palette) | **COMPLETED** | Sidebar, mobile sheet, breadcrumbs, skip link, palette, error pages. P1s fixed: focus returns when the mobile sheet closes (P1-8); full-strength focus outlines (P1-10); a Motion setting that stops every endless animation (P1-12). Safari's focus return after clicking Search fixed | — (the nested `<main>` is fixed: one `main`, a banner and a named nav, §18.2) |
| Responsive design | **COMPLETED** | No sideways scroll at 360, 390, 768 or 1280. Every visible control ≥ 44 px on touch. Layout shift under 0.1 on every page at 390 and 1280 (P1-13) | Emulated sizes only; no real device (T9). (Below 1024 px the sidebar is now a sheet, and phone tables are cards: §18.4) |
| Dark and light | **COMPLETED** | The switch persists across reloads. Axe passes on all 10 pages in each theme | — |
| Backend integration | IN PROGRESS | Gateway, Prometheus and config are wired and live; numbers equal Prometheus exactly. The config, the key list and the request log are now fetched on the server and are in the first HTML. Keys on, outages, budget exhaustion and a breaker trip pass against the real backend (QA report §17) | 6 data gaps need gateway endpoints |
| Authentication and security | IN PROGRESS | Loopback only; cross-origin POSTs refused; no secrets in any API response; security headers. **New: a nonce-based Content-Security-Policy** on every page, 0 violations in development and production | **No sign-in** (`console-login` gap; ADR 0009 Proposed). The playground's key path is now tested with keys on: no key string in any log, nothing in browser storage (QA report §17.3) |

**Count:** 10 COMPLETED, 2 IN PROGRESS, 3 BLOCKED, 0 NOT STARTED (22 Dec: 8, 4, 3; at the audit: 2, 10, 3). The 3 BLOCKED pages ship as known gaps (Harshan, 29 Dec). No review finding is open: the first round's 58 P2 and P3 findings are fixed (QA report §18), and so are the second round's 35 (QA report §20).

### 4.3 UI role reviews (the project's front-end standard)

Each review ran read-only on the code and screenshots of the afternoon. All three were held again on 29 Dec (below).

| Role | P1 | P2 | P3 | Fixed since | Still open |
|---|---|---|---|---|---|
| UX researcher and UX writer | 3 | 16 | 6 | all 25 | 0 |
| UI / visual and motion designer | 4 | 12 | 9 | all 25 | 0 |
| Accessibility (WCAG 2.2 AA) and front-end performance | 9 | 11 | 5 | all 25 | 0 |
| Product owner (Harshan) | — | — | — | — | Hasn't reviewed the console yet |

**Second round (29 Dec).** The three reviews were held again, read-only, on the whole console. Every first-round finding was fixed or fixed in part; each partly fixed one came back as a new finding. New findings, P1 / P2 / P3: UX 0 / 3 / 6; visual and motion 0 / 3 / 10; accessibility and performance 2 / 4 / 7. That is 35 in all. The two P1s: no visible keyboard focus in forced colours, and the command palette pointing screen readers at the wrong option. All 35 are fixed, each with a regression test that failed on the code before it. Four were done differently from the reviewer's suggestion, with the reason given (QA report §20.4). Axe: 0 violations in 40 scans.

**The bento Overview (F-28) had its own pre-ship review** by the three roles on 28 Dec: 1 P1 (a failed query read as "nothing happened") and 13 distinct P2s. All are fixed, three P2s partly; the parts not done are product choices listed for Harshan (QA report §19.4).

**The 13 distinct P1s are all fixed and verified** (toggle contrast was in two reviews). Each has a regression test and a before and after measurement; the tracker is `FAILOVERLM_E2E_QA_REPORT.md` §16.1. In short:
1. **UX:** "Failovers" / "From a fallback" → "Mid-answer failovers" / "Fallbacks", each defined.
2. **UX:** fixture key rows offer no Revoke (3 buttons → 0).
3. **UX:** the rate-limit panel gives the real `npm run keys -- list` command instead of pointing at fixtures.
4. **Visual and accessibility:** pressed toggles 1.06–1.16:1 → 17.69:1 light, 15.18:1 dark.
5. **Visual:** empty-state text on an opaque chip.
6. **Visual:** the request log at 1280: 80 px cut off → 0.
7. **Visual:** the playground's answer on screen at 390 and 768 (top at 1,035 px → 633 px).
8. **Accessibility:** focus returns when the mobile sheet closes (body → menu button or main content).
9. **Accessibility:** chart names written from the data (4 of 4 generated by ECharts → 0).
10. **Accessibility:** focus outlines solid, 2 px, full strength (1.91:1 → 3.82:1 light).
11. **Accessibility:** "streaming" badge 3.76:1 → 5.71:1.
12. **Accessibility:** a Motion setting stops every endless animation (15 → 0) and holds after a reload.
13. **Performance:** worst layout shift 0.428 → 0.044; every page under 0.1 at 390 and 1280.

---

## 5. E2E testing status

### 5.1 What was run, and the results

**After the second review round** (29 Dec). Same projects as below.

| Run | Result |
|---|---|
| Playwright, four projects, development server | **368 of 368** (11.7 min), 0 skipped, no retries |
| Playwright, four projects, production build with `CI=1` | **368 of 368 (10.1 min)** |
| The first full run, stopped at 152 of 365 | 4 failures: one from breaks left queued in the fake provider (BUG-27), three tests whose requirement the review changed (QA report §20.3) |
| Vitest | 28 files, **179 of 179** |
| TypeScript and ESLint, `web` | 0 errors / 0 problems |
| Production build (`next build`) | Compiled, TypeScript clean, 21 routes plus the proxy |
| Old-code check | Every new test fails on the code before its fix; two passed at first and were made stricter (QA report §20.5) |

**After the P1 remediation** (22 Dec, 17:50–18:57). Logs are kept as local test logs (not committed). Projects: Chromium desktop (1280 × 900), Chromium phone (360 × 780, touch), and Playwright's builds of Firefox and WebKit (1280 × 900).

| Run | When | Result |
|---|---|---|
| Playwright, Chromium (both projects), development server | 17:55 | 50 of 50 |
| Playwright, Firefox and WebKit, first run | 18:04 | 87 of 96. Nine real failures: a WebKit hydration mismatch, Safari's focus, Playwright's clipboard limit (QA report §16.8). All fixed |
| Playwright, all four projects | 18:20 | 145 of 146. WebKit's key builder: one Copy click timed out. Intermittent, root cause not determined (QA report §16.8) |
| Playwright, Firefox and WebKit / WebKit key tests × 20 | 18:26 / 18:28 | 96 of 96 / 40 of 40 |
| Playwright, all four projects, twice, after the last code change | 18:39, 18:45 | **146 of 146**, both times |
| Playwright, all four projects, against the production build with `CI=1` | 18:46–18:55 | **146 of 146** (5.5 min); HTML report written |
| Vitest | 18:56 | 16 files, **82 of 82**, 0 skipped |
| TypeScript and ESLint, `web` | 18:56 | 0 errors / 0 problems |
| Repository root: typecheck, lint and the gateway's tests, stores required | 18:46 | 0 / 0; **653 of 653**, 0 skipped |
| Production build (`next build`) | 18:46–18:55 | Compiled, TypeScript clean, 21 routes plus the proxy |
| Browser sweep on the production build: 10 pages × 390 light touch, 768 dark touch, 1280 light; every chart's table view on | 18:46–18:55 | 30 loads, 1,275 requests: 0 HTTP errors, 0 failed requests, 0 console or page errors, 0 sideways scroll; 0 axe violations with 16 chart tables on |
| Back, forward and refresh, production build | 18:46–18:55 | 6 of 6 as expected. Only the browser's own 404 status line; no React error in production |
| The P1 measurements, production build of the final code | 18:46–18:55 | 13 of 13 still fixed, with the same numbers as the first measurement (QA report §16.1): toggles 17.69:1 light and 15.18:1 dark, focus outlines 3.82:1 and 7.03:1, 0 Revoke buttons on fixture rows, the playground answer at 633 and 661 px. Layout shift at most 0.044 (Settings, 390 px); at 1280 only Routing shifts, by 0.005 |
| CSP, development and production | 17:45, 17:47 | 22 loads each: 0 violations (QA report §16.4). The suite's CSP test has run in every project of every run since |

**At 5d1c344** (22 Dec, 16:01–16:44), kept for the record:

| Run | When | Result |
|---|---|---|
| Playwright, full suite. Chromium only; projects desktop (1280×900) and mobile (360×780, touch) | 22 Dec, 16:36 | **32 passed, 0 failed, 0 skipped** |
| Playwright, earlier runs that day | 16:01 / 16:24 / 16:31 | 26 of 32 / 31 of 32 / 32 of 32. The 16:24 failure was a wrong assertion in the new palette test, fixed. The first run, before the first QA fixes, was 4 of 31 |
| Vitest (unit and component) | 16:34 | 12 files, **63 of 63** |
| TypeScript and ESLint, `web` and repository root | 16:34, 16:36 | 0 errors / 0 problems. `web/` is excluded from the root's checks, so v1's CI is unaffected |
| Production build (`next build`) | 16:36 | **PASS.** 21 routes, TypeScript clean |
| Browser sweep (as above, `next dev`) | 16:37 | 30 page loads, 1,299 requests: 0 HTTP errors, 0 failed requests, 0 console errors, 0 page errors, 0 sideways scroll, 0 axe violations |
| Numbers against Prometheus | 16:40–16:44 | Overview (6 tiles, 6h) and Usage (spend and tokens, 1h) equal Prometheus' own answer for the same query and time |
| Back, forward and refresh | 16:42 | Back and Forward work; a refresh keeps the request-log filter and page. Back from a filtered log leaves the page (filters replace the history entry, by design) |
| 404 page, development and production | 16:43 | Development logs one React warning about the theme script (BUG-10). Production logs only the browser's own 404 line |
| Security checks (curl, lsof) | 16:37 | Loopback binding, cross-origin POST 403, bad bodies 400, no secrets in 9 API responses, headers: PASS, except **no CSP**, since fixed |

### 5.2 What used real backends, and what used mocks or fixtures

- **Real backends:**
  - **Pages:** gateway `/health`, Prometheus (fed by the local gateway via OTLP), and the gateway config.
  - **Playground failover and Stop:** the real v1.0.0 gateway in front of its fake provider, the one the v1 tests use.
  - **Config parity test:** the gateway's own `parseConfig` against the console's reader, on every `config/*.json`.
- **Mocked (MSW), and not evidence of backend integration:** the Vitest tests `prometheus.test.ts`, `http.test.ts` and `api-routes.test.ts`.
- **Seeded, no network:** the Vitest component tests that render pages from a seeded query cache (`keys-view.test.tsx`, `plot-heights.test.tsx`). They check rendering, not integration.
- **Fixtures (labelled on screen):**
  - `requests.spec.ts` (the request log);
  - the revoke test in `keys.spec.ts`.

  The key builder itself uses no fixture.
- **Traffic:** synthetic only, from `traffic.mjs` and the playground. No real provider was called, so no number here is production evidence.
- **Real providers, separately (29 Dec):** the gateway the console reads was checked against Ollama, Gemini and OpenRouter: a rate limit, a rejected key and an empty answer each ended in a fallback that answered, logged as such ([record](docs/measurements/2026-12-29-live-providers.md)). That run fed no console page.

### 5.3 The six tests that failed at the audit: all fixed

IDs T-1 to T-6 are used here so they don't clash with the tracker in §7.

| # | Test | Type | Root cause | Fix | Now |
|---|---|---|---|---|---|
| T-1 | Command palette opens with Ctrl+K | Product bug, **High** | `CommandDialog` rendered the input and list without cmdk's `<Command>` root. It sat in the layout above `error.tsx`, so the whole console fell | Wrapped in `<Command>`. Added `app/error.tsx` and `app/global-error.tsx`. The test now covers shortcut, button, search, arrows, Enter, Escape and focus return | PASS |
| T-2, T-3 | Request logs, light and dark: axe `scrollable-region-focusable` | Product bug (WCAG 2.1.1) | The scrolling table container couldn't take focus | A table container that actually scrolls becomes a focusable, named region. So do chart table views. The extra outer scroll wrappers are gone | PASS |
| T-4 | 404 page title | Product bug, low | Streamed metadata isn't applied to a segment-level not-found in browsers | A React `<title>` in the page | PASS |
| T-5 | Mobile: every control ≥ 44 px | Product bug (project standard) | The coarse-pointer rule keyed on `data-slot="button"` only | Rule extended to every trigger slot; header logo link 44 px. **The test now checks every page**, not one | PASS |
| T-6 | Playground: Stop ends a stream | Test bug | The locator also matched a history entry containing "stop" | `exact: true` | PASS; Stop verified |

**Found and fixed while doing this:**
- the palette's fuzzy search put "Routing and failover" first for "dark";
- while searching, group order outranked better matches;
- the palette's search box was 32 px on phones;
- closing the palette dropped focus to the page body.

All four were product bugs, and all four are covered by the palette test and 6 new unit tests.

### 5.4 Not run yet

Keys on, real outages, budget exhaustion and a breaker trip were run on 23 Dec and pass (QA report §17).

| Area | Why it matters |
|---|---|
| Real Safari and Firefox, on real devices | Firefox and WebKit have run, but as Playwright's own builds on this machine (QA report §16.8) |
| Real phone or tablet | Only emulated viewports have run |
| INP | Not measured. LCP is now measured on the production build on loopback (68–148 ms, QA report §18.6); CLS was measured by the performance review and after each batch |

---

## 6. QA report status

**`FAILOVERLM_E2E_QA_REPORT.md`: written** at 5d1c344, and **updated** in the commit that adds this update. It has:
- the brief's 15 sections;
- 79 scenarios, each with expected, actual, status, evidence, and whether it rests on real, fixture or mocked data;
- the bugs, root causes and fixes;
- the open review findings and backend dependencies;
- a readiness assessment;
- **§16, the P1 remediation:** each finding's before and after numbers and regression test, the CSP, the CI job, the cross-browser runs and the stability record;
- §17, the real-backend tests; §18, the P2 and P3 batches; §19, the bento Overview; **§20, the second review round:** the re-check, each new finding and its fix, the changed tests, what was done differently and why, and the results.

**Counts:** 62 PASS, 0 FAIL, 6 BLOCKED, 11 NOT TESTED. At 5d1c344 they were 49, 10, 6 and 11 of 76: the 10 FAILs were the open P1s, and the 3 new scenarios are motion (I7), the production-build run (T11) and CI on GitHub (T12, NOT TESTED).

---

## 7. Pending tasks

**Priority:**
- **P0:** a critical security issue or a release or merge blocker.
- **P1:** important functionality or quality.
- **P2:** improvements.

**"Needs Harshan"** means it waits for his approval or decision.

| ID | Task | Priority | Status | Evidence | Next action |
|---|---|---|---|---|---|
| M-01 | Secret scanning and push protection on the public repo | P0 | PENDING (needs Harshan) | API: disabled | His approval, then turn on in Settings › Code security |
| M-02 | Branch rule on `main`: PRs only, `check` required, no force push or deletion | P0 | PENDING (needs Harshan) | API: not protected, 0 rulesets | His approval, then a ruleset |
| F-01 | Command palette crashes the console | P0 | **DONE** | §5.3 T-1; palette e2e passes; 0 errors | — |
| F-02 | 42 uncommitted v1.1 paths | P1 | **DONE** | Committed as c1394c4 | — |
| F-25 | 36cb54b named local tool-instruction files in its message and two comments | P1 (blocked any push of the branch) | **DONE** (29 Dec, his approval) | §2.3: rewritten, tree identical, 0 matches in every message and patch | — |
| M-03 | Dependabot alerts and security updates | P1 | PENDING (needs Harshan) | API: disabled | His approval |
| F-03 | Request log table not keyboard-scrollable (WCAG 2.1.1) | P1 | **DONE** | §5.3 T-2, T-3; axe clean | — |
| F-04 | Header controls under 44 px on touch | P1 | **DONE** | §5.3 T-5; test widened to every page | — |
| F-05 | Stop in the playground unverified (test locator) | P1 | **DONE** | §5.3 T-6 | — |
| F-06 | UX review: 3 P1 findings | P1 | **DONE** | QA report §16.1, P1-1 to P1-3 | — |
| F-07 | Visual review: 4 P1 findings | P1 | **DONE** | QA report §16.1, P1-4 to P1-7 | — |
| F-08 | Accessibility and performance review | P1 | **DONE** (received) | 9 P1, 11 P2, 5 P3 | Fixes tracked in F-23 |
| F-23 | Accessibility and performance P1s: the last 6 | P1 | **DONE** | QA report §16.1, P1-8 to P1-13 | — |
| F-09 | Test keys switched on, end to end (401/403/429, the playground key) | P1 | **DONE** (23 Dec) | QA report §17.3: 12 cases, no leaks; refusal words rewritten (BUG-16) | — |
| F-10 | Test real outages (Prometheus and gateway down) | P1 | **DONE** (23 Dec) | QA report §17.4: gateway down; Prometheus refusing and hung; BUG-17 and BUG-18 fixed | — |
| F-11 | Test real budget exhaustion (402) | P1 | **DONE** (23 Dec) | QA report §17.2: 402s 5 = Prometheus 5 = the console, after fixing BUG-15 | — |
| F-12 | Run the console's checks in CI | P1 | **DONE locally; not yet run on GitHub** | `console` job in `.github/workflows/ci.yml`: typecheck, lint, Vitest, build, then Playwright against the production build with Prometheus (QA report §16.7) | It runs on the first push or PR. Check its first run |
| F-13 | Decide ADR 0009 (console architecture) | P1 | PENDING (needs Harshan) | Status: Proposed | His review; Accept or change it |
| F-14 | Backend endpoints for the gaps: request-log, key-admin, budget-balance, breaker-state, models, console-login | P1 | **DEFERRED past v1.1** (Harshan, 29 Dec: the pages ship as known gaps) | `docs/console/integration-gaps.md` | Pick up after v1.1. Each needs an operator credential first |
| F-15 | Write `FAILOVERLM_E2E_QA_REPORT.md` | P1 | **DONE** | §6; §16 added for the P1 pass; §17 for the real-backend tests | — |
| F-16 | 404 page title in browsers | P2 | **DONE** | §5.3 T-4 | — |
| F-17 | No Content-Security-Policy header | P2 | **DONE** | Nonce-based policy in `proxy.ts`; 0 violations in development and production (QA report §16.4) | — |
| F-18 | Review P2/P3: 58 at the start (UX 22, visual 21, accessibility and performance 15); all 58 fixed in five batches | P2 | **DONE** | QA report §18; re-checked by the second round (§20) | — |
| F-29 | The second review round: the three reviews held again; 35 new findings (2 P1, 10 P2, 23 P3), and BUG-27 from the full run | P1 | **DONE** (29 Dec, local commit) | QA report §20: each with a regression test that fails before its fix | — |
| F-30 | v1.1 part 2: routing by task difficulty (a scorer picks a cheap or a strong tier; an exact-answer eval set; quality and cost targets) | P1 | PENDING (needs Harshan: the design's decisions) | Design draft, 16 decisions with defaults; about 22 hours of build | His answers, then build in slices with walkthroughs; his exercise stays his |
| F-31 | v1.1 part 3: tools over MCP (an MCP endpoint on the gateway, tool permissions by tenant key, a stdio bridge) | P1 | PENDING (needs Harshan: the design's decisions) | Same draft; about 22 hours of build | After part 2, by the draft's default order |
| F-19 | Circuit-breaker trip shown on Providers | P2 | **DONE** (23 Dec) | QA report §17.1: 12 resets, closed → open, 4 skips, half_open → closed, all shown on Providers | — |
| F-20 | Firefox and WebKit runs | P2 | **DONE** (Playwright's engines, not real browsers on devices) | `E2E_ENGINES=firefox,webkit`; results in QA report §16.8 | Real Safari and Firefox on devices stay NOT TESTED (T9) |
| F-21 | Product-owner review and teach-back walkthrough of v1.1 | P2 | PENDING (Harshan's time) | Never held | Walk through the code and the screens with him |
| F-22 | Handbook chapter for v1.1 | P2 | **DONE** (c3aff1d; updated with this change) | `docs/handbook/src/chapters/25-console.html` | Keep it current as parts 2 and 3 land |
| F-24 | The 404 page logs a React warning about the theme script in development | P3 | OPEN (development only); **root cause found** | QA report §16.5: React draws next-themes' script in the browser on the not-found path; it never runs; production is silent | Replace next-themes' script with the console's own, or wait for a fix upstream |
| F-26 | Decide whether Back should step through request-log filters | P2 | PENDING (product decision) | Filters use `history: "replace"` | Keep, or switch paging to push |
| F-27 | Decide the 12 open questions in `docs/console/gateway-endpoints.md` (request log, key admin and budget endpoints; operator credential; whether a tenant key may read its own rows) | P1 | **DEFERRED past v1.1**, with F-14 | The proposal, marked Proposed; nothing built | After v1.1 |
| F-28 | Bento layout for the console's Overview | P2 | **DONE** (28 Dec, local commit) | QA report §19: the layout at four widths, the pre-ship role review and its fixes, layout shift 0.0004–0.012, axe in light and dark, touch sizes, contrast ≥ 5.3:1 on the tints | §19.4 item 1 done (the toggle, 29 Dec). Items 2 to 6 and his look at the screens (F-21) |
| M-04 | Private vulnerability reporting and `SECURITY.md` | P2 | NOT STARTED | API: disabled | Turn it on and add a short `SECURITY.md`, on his approval |
| M-05 | Delete the 39 merged branches on GitHub | P2 | PENDING (needs Harshan) | §2.1 | His call; no commits are lost |
| M-06 | Bring Harshan's local `main` up to date (63 behind) | P2 | PENDING (needs Harshan) | §2.2 | `git fetch` then a fast-forward, on his word |
| R6 | Ship post | P2 | **PARKED** (Harshan's) | Checklist R6 | His call; he writes it |

---

## 8. Blockers and risks

1. **A public repo without guards.** Without push protection or a branch rule, one wrong push to `main` (a secret, a force push) is possible and wouldn't be blocked.
2. **The v1.1 branch exists on this machine only.** F-25 is done, so nothing stops a push but Harshan's word. Until then its commits live in one local repository.
3. **Three of the ten console pages are capped by the backend, and ship that way** (Harshan, 29 Dec). The request log, key management and budget balance can't go live until the gateway has operator endpoints and an operator credential. A proposal is written (F-27); it waits past v1.1.
4. **The second round's fixes haven't had a third review.** The reviews were held again on 29 Dec and their 35 findings are fixed, each with a regression test and screenshots (QA report §20). **No review finding is open.**
5. **The console's CI job has never run on GitHub.** Its steps pass on this machine, but the first real run happens only after a push (F-12).
6. **v1.1 grew.** Parts 2 and 3 are about 44 hours of build after the 16 decisions: late February at 6 hours a week.
7. **Evidence level.**
   - Everything comes from one machine on loopback, with synthetic traffic and the fake provider: **Project** level, not production.
   - Chromium, plus Playwright's own builds of Firefox and WebKit. Not real browsers on real devices, and only emulated sizes.

---

## 9. Completion percentages, and how they were worked out

| Area | % | Calculation |
|---|---|---|
| v1.0.0 release closure | **98%** | `COMPLETION_CHECKLIST.md`: 48 of 49 complete. Only R6 (parked) is open |
| v1.0.0 maintenance | **20%** | The 5 items in `docs/handover.md` "After the release", plus the closing PR: (1) closing PR ✔; (2) secret scanning and push protection ✘; (3) Dependabot ✘; (4) branch rule ✘; (5) old branches ✘. 1 of 5 |
| v1.1 part 1, the console | **73%** | 15 features (§4.2). COMPLETED = 1, IN PROGRESS = 0.5, BLOCKED = 0: (10 × 1 + 2 × 0.5 + 3 × 0) / 15 = 11 / 15. Was 67% (8, 4, 3): the real-backend tests closed the last item on Providers and the playground. The 2 still in progress depend on gateway work or a decision (endpoints, sign-in) |
| E2E testing | **100%** | 14 planned areas. **Run and green = 1** (all 14 areas): Playwright suite, re-run of fixed failures, Vitest, axe, console and network, responsive, real failover, production build, security (the CSP is in), other browsers (Playwright's Firefox and WebKit; real devices are T9, not one of the 14). Keys on, outages, budget exhaustion and the breaker trip were **run and green on 23 Dec** (QA report §17). 14 / 14 = 100%. Was 71%. Not among the 14, and still NOT TESTED: real devices (T9), INP (T10; LCP is measured on loopback, QA report §18.6), the CI job on GitHub (T12), the root-layout error page (A9) |
| v1.1 parts 2 and 3 | **0% built** | Design drafted with 16 decisions open; nothing built |
| Documentation and QA reporting | **75%** | 8 documents: `web/README.md` with the library table ✔; integration gaps ✔; this status report ✔; `FAILOVERLM_E2E_QA_REPORT.md` ✔; ADR 0009 written but Proposed (0.5); the gateway endpoint proposal written, 12 decisions open (0.5); handbook chapter ✔ (c3aff1d); v1.1 release notes ✘. 6 / 8. Was 5 / 8 (63%) |

---

## 10. Recommended next steps

1. **Turn on the repo guards** (M-01, M-02, M-03). *(Needs Harshan's OK.)*
2. **Harshan answers the 16 design decisions** for parts 2 and 3 (F-30, F-31). Building starts after that: difficulty routing first, in slices, each ending with a walkthrough; his exercise in each part stays his.
3. **Harshan's walkthrough of the console** as product owner (F-21), and ADR 0009 (F-13).
4. **Push the branch and open the PR,** on his word "push". The console's CI job then has its first run (F-12).
5. Done since the last update: F-25 (the commit rewrite), F-18 and F-29 (both review rounds), F-22 (the handbook chapter), BUG-23 and BUG-27. F-14 and F-27 wait past v1.1, by his decision.

Nothing in this audit or its update was pushed, merged, tagged or deployed. No GitHub setting was changed, and no branch was deleted.
