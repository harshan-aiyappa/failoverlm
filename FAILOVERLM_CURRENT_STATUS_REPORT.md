# FailoverLM: current status report

**Audit date:** 22 Dec 2026, 15:40–16:20 IST.
**Updated:** 22 Dec 2026, 16:20–16:55 IST, after the command-palette fix and the browser-test pass.

**Method.** Every fact below was checked for the audit or for the update, not copied from an earlier report:
- `git` on the repository and its worktrees;
- the GitHub API (`gh`, read-only) and `git ls-remote`;
- the CI logs;
- fresh test runs, a production build, and scripted browser runs against the running console.

Where something comes only from an earlier record, it says so.

**What changed since the audit:**
- The 42 uncommitted paths were committed locally as c1394c4.
- The command palette and the five other failing browser tests were fixed. The fixes, this update and the new `FAILOVERLM_E2E_QA_REPORT.md` are in the commit that adds this update.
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
- **The v1.1 console works, but isn't ready to merge.**
  - All 10 pages exist, and the production build passes. 8 pages read live data, and their numbers match Prometheus exactly. The Request log and the key list show only labelled fixtures, because the v1.0.0 gateway has no endpoint for them.
  - **Fixed since the audit:**
    - the command-palette crash;
    - the five other failing tests;
    - four further bugs found while fixing them (§5.3);
    - root error pages added.
  - **Open:**
    - **13 distinct P1 findings from the three UI role reviews**: 3 UX, 4 visual, 7 accessibility and performance; one appears in two reviews (§4.3);
    - six data gaps that need gateway endpoints;
    - untested real-backend paths: keys on, outages, budget exhaustion, a breaker trip.
  - All v1.1 work is committed on the local branch `feature/v1.1-web`. Nothing is uncommitted, and nothing is pushed.
- **E2E testing:**
  - Playwright: **32 of 32 pass**. Vitest: **63 of 63**.
  - Scenarios: 76 planned. 49 PASS, 10 FAIL, 6 BLOCKED, 11 NOT TESTED. That's 83% of those run.
  - Every FAIL is an open review finding, not a broken test.
- **`FAILOVERLM_E2E_QA_REPORT.md` now exists** at the repository root.

| Area | Done | How it's counted (§9) |
|---|---|---|
| v1.0.0 release closure | **98%** | 48 of 49 checklist items |
| v1.0.0 maintenance | **20%** | 1 of 5 post-release items |
| v1.1 frontend | **47%** | 15 features, half credit for in progress. Unchanged: review P1s still hold 10 features at IN PROGRESS |
| E2E testing | **61%** | 14 test areas, half credit for areas run with failures |
| Documentation and QA reporting | **64%** | 7 documents, half credit for a proposed ADR |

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
| Worktree `failoverlm-web` (a temporary local worktree) | `feature/v1.1-web` | c1394c4, plus the commit that adds this update | The v1.1 console. 4 commits ahead of `origin/main`, never pushed |
| Worktree `failoverlm-close` (a temporary local worktree) | `release/v1-close` | 41c1559 | Merged as PR #42; nothing left in it |
| Worktree `failoverlm-day` (a temporary local worktree) | `release/v1-day` | 1d98220 | Merged as PR #41; nothing left in it |

### 2.3 The v1.1 branch in detail

- **Commits, local only.** The author and committer of all four is harshan.aiyappa (gmail). No trailers.

  | Commit | Message | Content |
  |---|---|---|
  | 1f92a0b | `build(web): v1.1 console package, design tokens and UI kit` | — |
  | 36cb54b | `feat(web): console pages over the gateway's published interfaces` | — |
  | c1394c4 | `test(web): console test suites, accessibility fixes and the v1.1 status report` | The 42 paths that were uncommitted at the audit, plus this report's first version |
  | (this update) | — | The palette fix, root error pages, scroll regions, touch sizes, the 404 title, the palette search filter, test fixes, this update and the QA report |

- **Uncommitted:** nothing, once the update is committed.
- **Where the commits live:** the worktree is a temporary local folder, but its commits are stored in the main checkout's repository, so they survive if the folder is cleaned. They exist on this one machine only.
- **Scans, before the update was committed:**
  - gitleaks 8.30.1: no leaks;
  - attribution and employer/local-path patterns: 0 matches in the changed files and the message;
  - no tool-instruction or `.env` files in the branch.
- **Before any push:** 36cb54b's message and two of its code comments name local tool-instruction files. The current tree is clean, because c1394c4 reworded both comments. But pushing the branch as it is would publish 36cb54b as it stands. Rewording it means rewriting that commit, which needs Harshan's decision.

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
| Overview | IN PROGRESS | Live: gateway `/health`, Prometheus SLI, request rate, failovers, TTFT, spend. All six tiles equal Prometheus at the same time. Axe passes in light and dark | UX P1: "Failovers" next to "From a fallback" reads as a contradiction. Visual P1s: toggle on-state, empty-state text. Accessibility P1s: chart names overwritten by ECharts; layout shift 0.56 at 390 px |
| Providers | IN PROGRESS | Live per-provider attempts, TTFT, breaker transitions (Prometheus). Axe passes | Visual P1s. Chart names (accessibility P1). A breaker transition has never been shown with real data. Live breaker state is a gap (`breaker-state`) |
| Models | **COMPLETED** | Targets and prices from the config, equal to the gateway's own parser. Axe passes, no console errors | `/v1/models` is a gap. UX P2: the lead text and 390 px columns |
| Routing and failover | IN PROGRESS | Route chains from the config; failovers by reason and method (Prometheus). Axe passes | The same UX P1 (failover vs fallback labels), the visual P1s, chart names, layout shift 0.31 at 390 px. At 768 px a chain connector is orphaned |
| Request logs | **BLOCKED** | Table, server-side filters and paging, URL state and keyboard scrolling all work, but **on fixtures only**. No gateway endpoint reads the ledger (`request-log`) | Backend: `GET /v1/admin/attempts`. At 1280 the Cost and Took columns are past the edge (visual P1) |
| Usage and costs | IN PROGRESS | Live spend and tokens by model and route, on the budget basis (shadow price). Spend and tokens equal Prometheus at the same time | Visual P1s, chart names. UX P2: spend wording reads like a bill. Per-tenant spend is a gap |
| Budgets and limits | **BLOCKED** | Caps from the config and refusals from Prometheus are live | Remaining balance has no endpoint (`budget-balance`). UX P1: the rate-limit panel points at fixture numbers. Visual P1s |
| API key management | **BLOCKED** | The key builder writes a correctly shell-quoted `npm run keys` command (tested). The revoke builder works. The key list is fixtures only | No key-admin endpoint (`key-admin`). UX P1: "Revoke…" on fixture rows produces a real-looking command for a key that doesn't exist. Layout shift 0.42 at 390 px |
| Failover Playground | IN PROGRESS | **A real failover through the real gateway passes E2E**, with the hand-over marked. **Stop is now verified** (test fixed) | Visual P1: on phones and tablets the answer streams below the fold. Accessibility P1: the "streaming" badge is 3.76:1. Never run with keys on |
| Settings | IN PROGRESS | Theme, data sources (live status), config summary, environment variable names | Visual and accessibility P1: the selected theme option is nearly invisible. UX P2: at 390 px the "why it's down" column is hidden. Writing settings is out of scope by design |
| App shell (sidebar, header, breadcrumbs, palette) | IN PROGRESS | Sidebar, mobile sheet, breadcrumbs and skip link work. **The command palette works:** shortcut, button, search, arrow keys, Enter, Escape, focus return. **Error pages:** `app/error.tsx` and `app/global-error.tsx` | Accessibility P1s: focus lost when the mobile sheet closes; focus outlines at 50% alpha; endless background animations with no pause. P2: the header sits inside a nested `<main>` |
| Responsive design | IN PROGRESS | No sideways scroll at 360, 390, 768 or 1280. **Every visible control on every page is ≥ 44 px on touch**, the palette included | Visual P1: the playground on phones. Layout shift (P1). At 768 the sidebar leaves 512 px for content (visual P2) |
| Dark and light | **COMPLETED** | The switch persists across reloads. Axe passes on all 10 pages in each theme | — |
| Backend integration | IN PROGRESS | Gateway, Prometheus and config are wired and live; Overview and Usage numbers equal Prometheus exactly. The playground goes through the real gateway | 6 data gaps need gateway endpoints. Keys-on, outage and budget-exhaustion paths are untested against a real backend |
| Authentication and security | IN PROGRESS | Re-checked at the update: every port listens on 127.0.0.1; cross-origin POSTs are refused (403); bad bodies get 400; no key, token, database or Valkey URL in any of the 9 API responses; the security headers are present | **No sign-in** (`console-login` gap; by design, loopback only, ADR 0009 Proposed). **No Content-Security-Policy header.** The playground's key path (auth on) is untested |

**Count:** 2 COMPLETED, 10 IN PROGRESS, 3 BLOCKED, 0 NOT STARTED. Unchanged since the audit. The fixes cleared every failing test, but each IN PROGRESS feature still has at least one open review P1.

### 4.3 UI role reviews (the project's front-end standard)

Each review ran read-only on the code and screenshots of the afternoon.

| Role | P1 | P2 | P3 | Fixed since | Still open |
|---|---|---|---|---|---|
| UX researcher and UX writer | 3 | 16 | 6 | 0 | 25 |
| UI / visual and motion designer | 4 | 12 | 9 | 0 | 25 |
| Accessibility (WCAG 2.2 AA) and front-end performance | 9 | 11 | 5 | 3 in full; 1 in part | 22 |
| Product owner (Harshan) | — | — | — | — | Hasn't reviewed the console yet |

**Fixed since the audit** (all from the accessibility review):
- P1 #1, the palette crash;
- P1 #7, scroll regions that a keyboard couldn't reach;
- P2 #18, touch targets;
- the palette half of P1 #2 (focus returns on close). The mobile sheet half is still open.

**The 13 open P1s:**
1. **UX:** "Failovers" and "From a fallback" contradict each other on Overview and Routing.
2. **UX:** "Revoke…" on fixture key rows looks functional but isn't.
3. **UX:** the Budgets rate-limit panel sends the user to fixture numbers.
4. **Visual and accessibility:** the selected state of every toggle is nearly invisible (1.06–1.16:1).
5. **Visual:** empty-state text sits on the backdrop's track lines and looks struck through.
6. **Visual:** the Request log table is cut off at 1280.
7. **Visual:** the Playground's hand-over happens off-screen on phones and tablets.
8. **Accessibility:** focus drops to the page body when the mobile navigation sheet closes (2.4.3).
9. **Accessibility:** ECharts overwrites every chart's accessible name with generated text (1.1.1).
10. **Accessibility:** focus outlines are drawn at 50% alpha, about 1.9:1 in light (1.4.11, 2.4.7).
11. **Accessibility:** the playground's "streaming" badge text is 3.76:1 (1.4.3).
12. **Accessibility:** endless background animations with no in-page pause (2.2.2).
13. **Performance:** layout shift up to 0.56 while data loads (Overview at 390 px; target under 0.1).

---

## 5. E2E testing status

### 5.1 What was run, and the results

| Run | When | Result | Evidence |
|---|---|---|---|
| Playwright, full suite. Chromium only; projects desktop (1280×900) and mobile (360×780, touch) | 22 Dec, 16:36 | **32 passed, 0 failed, 0 skipped** | local test logs (not committed) |
| Playwright, earlier runs today | 16:01 / 16:24 / 16:31 | 26 of 32 / 31 of 32 / 32 of 32 | The 16:24 failure was a wrong assertion in the new palette test, fixed. The first run, before the first QA fixes, was 4 of 31 |
| Vitest (unit and component) | 16:34 | 12 files, **63 of 63** (57 plus 6 for the new search filter) | local test logs (not committed) |
| TypeScript and ESLint (`web`) | 16:34 | 0 errors / 0 problems | local test logs (not committed) |
| TypeScript and ESLint, repository root | 16:36 | 0 / 0 | `web/` is excluded from both, so v1's CI is unaffected |
| Production build (`next build`) | 16:36 | **PASS.** 21 routes, TypeScript clean | local test logs (not committed) |
| Browser sweep: 10 pages × 390 light touch, 768 dark touch, 1280 light; every chart's table view switched on | 16:37 | 30 page loads, 1,299 requests: **0 HTTP errors, 0 failed requests, 0 console errors, 0 page errors, 0 sideways scroll, 0 axe violations**. 85 polls cancelled by moving to the next page (expected) | local test logs (not committed) |
| Numbers against Prometheus | 16:40–16:44 | Overview (6 tiles, 6h) and Usage (spend and tokens, 1h) equal Prometheus' own answer for the same query and time | Console API vs `/api/v1/query` |
| Back, forward and refresh | 16:42 | Back and Forward between pages work; a refresh keeps the request-log filter and page. Back from a filtered log leaves the page, because filters replace the history entry (by design) | local test logs (not committed) |
| 404 page, development and production | 16:43 | Development logs one React warning about the theme script (BUG-10 in the QA report). The production build logs only the browser's own 404 line | local test logs (not committed) |
| Security checks (curl, lsof) | 16:37 | Loopback binding PASS; cross-origin POST 403 PASS; bad bodies 400 PASS; no secrets in 9 API responses PASS; headers PASS except **no CSP** | §4.2 |

### 5.2 What used real backends, and what used mocks or fixtures

- **Real backends:**
  - **Pages:** gateway `/health`, Prometheus (fed by the local gateway via OTLP), and the gateway config.
  - **Playground failover and Stop:** the real v1.0.0 gateway in front of its fake provider, the one the v1 tests use.
  - **Config parity test:** the gateway's own `parseConfig` against the console's reader, on every `config/*.json`.
- **Mocked (MSW), and not evidence of backend integration:** the Vitest tests `prometheus.test.ts`, `http.test.ts` and `api-routes.test.ts`.
- **Fixtures (labelled on screen):**
  - `requests.spec.ts` (the request log);
  - the revoke test in `keys.spec.ts`.

  The key builder itself uses no fixture.
- **Traffic:** synthetic only, from `traffic.mjs` and the playground. No real provider was called, so no number here is production evidence.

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

| Area | Why it matters |
|---|---|
| Keys switched on (`--auth`): 401, 403, 429 with real keys through the console and the playground | The only real check of the key path and its error copy. The local stack's `--auth` switch exists but has never been run |
| Real outages: stop Prometheus, stop the gateway | Not-connected and error states, checked against a real failure, not a unit test |
| Real budget exhaustion (402) | The Budgets refusal charts with real data |
| Circuit-breaker trip (≥10 calls, ≥50% failing, inside 30 s) | The Providers "breaker changes" panel with real data |
| Firefox and WebKit | Only Chromium has run |
| Real phone or tablet | Only emulated viewports have run |
| LCP and INP | Not measured. CLS was measured by the performance review |

---

## 6. QA report status

**`FAILOVERLM_E2E_QA_REPORT.md`: written**, at the repository root, in the same commit as this update. It has:
- the brief's 15 sections;
- 76 scenarios, each with expected, actual, status, evidence, and whether it rests on real, fixture or mocked data;
- the bugs, root causes and fixes;
- the open review findings and backend dependencies;
- a readiness assessment.

**Counts:** 49 PASS, 10 FAIL, 6 BLOCKED, 11 NOT TESTED.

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
| F-25 | 36cb54b names local tool-instruction files in its message and two comments | P1 (blocks any push of the branch) | PENDING (needs Harshan) | §2.3 | His decision on rewording 36cb54b before the branch is pushed |
| M-03 | Dependabot alerts and security updates | P1 | PENDING (needs Harshan) | API: disabled | His approval |
| F-03 | Request log table not keyboard-scrollable (WCAG 2.1.1) | P1 | **DONE** | §5.3 T-2, T-3; axe clean | — |
| F-04 | Header controls under 44 px on touch | P1 | **DONE** | §5.3 T-5; test widened to every page | — |
| F-05 | Stop in the playground unverified (test locator) | P1 | **DONE** | §5.3 T-6 | — |
| F-06 | UX review: 3 P1 findings | P1 | PENDING | §4.3 items 1–3 | Fix the labels, hide fixture-row actions, rewrite the Budgets rate-limit panel |
| F-07 | Visual review: 4 P1 findings | P1 | PENDING | §4.3 items 4–7 | Toggle on-state, empty-state chip, request table breakpoints, playground order |
| F-08 | Accessibility and performance review | P1 | **DONE** (received) | 9 P1, 11 P2, 5 P3 | Fixes tracked in F-23 |
| F-23 | Accessibility and performance P1s still open: 6 (toggle contrast is counted under F-07) | P1 | PENDING | §4.3 items 8–13 | Sheet focus return, `aria:{enabled:false}` in ECharts, full-strength focus outlines, badge colour, a motion setting, skeletons shaped like the content |
| F-09 | Test keys switched on, end to end (401/403/429, the playground key) | P1 | NOT STARTED | §5.4 | `npm run stack -- --with-stores --auth`, create keys against the local Postgres, run the console with fixtures off |
| F-10 | Test real outages (Prometheus and gateway down) | P1 | NOT STARTED | §5.4 | Stop the local containers and processes, check the not-connected states, restore |
| F-11 | Test real budget exhaustion (402) | P1 | NOT STARTED | §5.4 | Spend tenant `demo`'s `summarise` cap (5,000 µ$) through the playground |
| F-12 | Run the console's checks in CI | P1 | NOT STARTED | `.github/workflows/ci.yml` runs only the root `npm run check` | Add a `web` job: typecheck, lint, Vitest, build. Playwright later |
| F-13 | Decide ADR 0009 (console architecture) | P1 | PENDING (needs Harshan) | Status: Proposed | His review; Accept or change it |
| F-14 | Backend endpoints for the gaps: request-log, key-admin, budget-balance, breaker-state, models, console-login | P1 | **BLOCKED** (needs gateway work and a scope decision) | `docs/console/integration-gaps.md` | Decide whether v1.1 adds operator endpoints to the gateway. Each needs an operator credential first |
| F-15 | Write `FAILOVERLM_E2E_QA_REPORT.md` | P1 | **DONE** | §6 | Re-run and update it after F-06, F-07, F-23 and F-09 to F-11 |
| F-16 | 404 page title in browsers | P2 | **DONE** | §5.3 T-4 | — |
| F-17 | No Content-Security-Policy header | P2 | OPEN | `curl -I` | Add a CSP in `next.config.ts` and check that charts and fonts still load |
| F-18 | Review P2/P3 still open: UX 22, visual 21, accessibility and performance 15 | P2 | PENDING | §4.3 | Fix before merge, per the project's front-end standard |
| F-19 | Circuit-breaker trip shown on Providers | P2 | NOT STARTED | §5.4 | Break `primary` before the first token on 10 calls inside 30 s |
| F-20 | Firefox and WebKit runs | P2 | NOT STARTED | §5.4 | Add Playwright projects |
| F-21 | Product-owner review and teach-back walkthrough of v1.1 | P2 | PENDING (Harshan's time) | Never held | Walk through the code and the screens with him |
| F-22 | Handbook chapter for v1.1 | P2 | PENDING (deferred) | No v1.1 chapter | After the console is accepted, then `npm run handbook` |
| F-24 | The 404 page logs a React warning about the theme script in development | P2 | OPEN (development only) | QA report BUG-10; the production build is clean | Watch for a `next-themes` release that avoids it; no change to production behaviour |
| F-26 | Decide whether Back should step through request-log filters | P2 | PENDING (product decision) | Filters use `history: "replace"` | Keep, or switch paging to push |
| M-04 | Private vulnerability reporting and `SECURITY.md` | P2 | NOT STARTED | API: disabled | Turn it on and add a short `SECURITY.md`, on his approval |
| M-05 | Delete the 39 merged branches on GitHub | P2 | PENDING (needs Harshan) | §2.1 | His call; no commits are lost |
| M-06 | Bring Harshan's local `main` up to date (63 behind) | P2 | PENDING (needs Harshan) | §2.2 | `git fetch` then a fast-forward, on his word |
| R6 | Ship post | P2 | **PARKED** (Harshan's) | Checklist R6 | His call; he writes it |

---

## 8. Blockers and risks

1. **A public repo without guards.** Without push protection or a branch rule, one wrong push to `main` (a secret, a force push) is possible and wouldn't be blocked.
2. **The v1.1 branch can't be pushed as it is.** 36cb54b has to be reworded first (F-25). Until it's pushed, the four commits exist on this machine only.
3. **Three of the ten console pages are capped by the backend.** The request log, key management and budget balance can't go live until the gateway has operator endpoints and an operator credential. That's gateway work outside the frontend, and a decision ADR 0009 leaves open.
4. **13 open P1 review findings.** The project's front-end standard requires them fixed before merge.
5. **The console isn't in CI.** A change could break `web/` and v1's CI would still be green.
6. **Evidence level.**
   - Everything comes from one machine on loopback, with synthetic traffic and the fake provider: **Project** level, not production.
   - Only Chromium has been tested, and only at emulated sizes.

---

## 9. Completion percentages, and how they were worked out

| Area | % | Calculation |
|---|---|---|
| v1.0.0 release closure | **98%** | `COMPLETION_CHECKLIST.md`: 48 of 49 complete. Only R6 (parked) is open |
| v1.0.0 maintenance | **20%** | The 5 items in `docs/handover.md` "After the release", plus the closing PR: (1) closing PR ✔; (2) secret scanning and push protection ✘; (3) Dependabot ✘; (4) branch rule ✘; (5) old branches ✘. 1 of 5 |
| v1.1 frontend | **47%** | 15 features (§4.2). COMPLETED = 1, IN PROGRESS = 0.5, BLOCKED = 0: (2 × 1 + 10 × 0.5 + 3 × 0) / 15 = 7 / 15. Unchanged since the audit. The fixes removed every test failure, but the status rule also counts open review P1s, and each IN PROGRESS feature still has one |
| E2E testing | **61%** | 14 planned areas. **Run and green = 1** (8 areas): Playwright suite, re-run of fixed failures, Vitest, axe, console and network, responsive, real failover, production build. **Run with failures = 0.5** (1 area): security (no CSP). **Not run = 0** (5 areas): keys on, outages, budget exhaustion, breaker trip, other browsers. (8 + 0.5) / 14 = 61%. The audit's 43% counted Playwright, axe and responsive at half credit; they are green now |
| Documentation and QA reporting | **64%** | 7 documents: `web/README.md` with the library table ✔; integration gaps ✔; this status report ✔; `FAILOVERLM_E2E_QA_REPORT.md` ✔; ADR 0009 written but Proposed (0.5); handbook chapter ✘; v1.1 release notes ✘. 4.5 / 7 |

---

## 10. Recommended next steps

1. **Turn on the repo guards** (M-01, M-02, M-03). *(Needs Harshan's OK.)*
2. **Fix the 13 open review P1s** (F-06, F-07, F-23). Then the P2s, per the project's front-end standard. Re-run the suite and the sweep after each batch.
3. **Run the remaining real-backend tests:** keys on, outages, budget exhaustion, breaker trip (F-09 to F-11, F-19). Then update the QA report from those runs.
4. **Add the console to CI** (F-12) and a CSP (F-17).
5. **Harshan decides four things:**
   - ADR 0009 (F-13);
   - whether v1.1 includes the gateway operator endpoints (F-14);
   - how to reword 36cb54b before any push (F-25);
   - whether Back should step through filters (F-26).

   After that come the walkthrough (F-21) and the handbook chapter (F-22).

Nothing in this audit or its update was pushed, merged, tagged or deployed. No GitHub setting was changed, and no branch was deleted.
