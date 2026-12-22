# FailoverLM: current status report

**Audit date:** 22 Dec 2026, 15:40–16:20 IST.

**Method.** Every fact below was checked again for this audit, not copied from an earlier report:
- `git` on the repository and its worktrees;
- the GitHub API (`gh`, read-only);
- the CI logs;
- fresh test runs, a production build, and a scripted browser sweep of the running console.

Where something comes only from an earlier record, it says so.

**What the audit changed:** nothing in the application. It added this file, local test logs (not committed), and a production build in `web/.next` (git-ignored). Application edits made earlier the same afternoon, before the audit was asked for, are listed in §2.3 as uncommitted work.

---

## 1. Executive summary

- **v1.0.0 is released, tagged and public.**
  - The checklist stands at 48 of 49. The one open item is R6, the ship post, which Harshan parked.
  - `main` is at deb7141, and CI is green on it: 653 of 653 tests, 0 skipped.
  - The tag `v1.0.0` points at 1720599, which is in `main`. Since the tag, only documents have changed.
- **v1.0.0 maintenance has barely started.**
  - The closing PR (#42) is merged.
  - On a public repo, secret scanning, push protection, Dependabot alerts and a branch rule on `main` are all still **off**.
  - 39 merged branches are still on GitHub.
- **The v1.1 console is built, but not ready to ship.**
  - All 10 pages exist, and the production build passes. 8 pages read live data. The Request log and the key list show only labelled fixtures, because the v1.0.0 gateway has no endpoint for them.
  - Open problems:
    - **one crash:** opening the command palette takes the whole console down;
    - five more failing browser tests: four product bugs and one test bug;
    - **7 P1 findings from the UI reviews:** 3 UX and 4 visual. The accessibility and performance review is still to come (§4.3).
  - The work sits on a local branch (`feature/v1.1-web`, 2 commits), plus **42 uncommitted paths in a temporary folder**.
- **E2E testing is under way, not finished.**
  - Playwright: 26 of 32 pass (81%).
  - Not yet run: keys switched on, real outages, real budget exhaustion, a circuit-breaker trip, other browsers.
- **The QA report `FAILOVERLM_E2E_QA_REPORT.md` doesn't exist yet: PENDING.**

| Area | Done | How it's counted (§9) |
|---|---|---|
| v1.0.0 release closure | **98%** | 48 of 49 checklist items |
| v1.0.0 maintenance | **20%** | 1 of 5 post-release items |
| v1.1 frontend | **47%** | 15 features, half credit for in progress |
| E2E testing | **43%** | 14 test areas, half credit for areas run with failures |
| Documentation and QA reporting | **50%** | 7 documents, half credit for a proposed ADR |

---

## 2. Verified repository state

### 2.1 GitHub (`harshan-aiyappa/failoverlm`)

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
| Branches besides `main` | 39. Every one is an ancestor of `main`, so all are merged |
| Licence | `LICENSE` is Apache-2.0 (201 lines); the GitHub licence API reports `Apache-2.0`; `package.json` says the same |

### 2.2 Local checkouts

| Checkout | Branch | Commit | State |
|---|---|---|---|
| `workspace/failoverlm` (Harshan's) | `feature/exercise-4-lua` | 3824689 (14 Dec, merge of PR #18) | Untracked `.vscode/` only. The branch is local only (not on GitHub). Its tip is already in `main`, 66 commits behind. Not touched |
| The same repo's local `main` | `main` | 0f82a94 (14 Dec) | 63 commits behind `origin/main`. Not touched |
| Worktree `failoverlm-web` (a temporary local worktree) | `feature/v1.1-web` | **36cb54b** | The v1.1 console. 2 commits ahead of `origin/main`, never pushed |
| Worktree `failoverlm-close` (a temporary local worktree) | `release/v1-close` | 41c1559 | Merged as PR #42; nothing left in it |
| Worktree `failoverlm-day` (a temporary local worktree) | `release/v1-day` | 1d98220 | Merged as PR #41; nothing left in it |

### 2.3 The v1.1 branch in detail

- **Commits, local only:**
  - 1f92a0b `build(web): v1.1 console package, design tokens and UI kit`
  - 36cb54b `feat(web): console pages over the gateway's published interfaces`

  The author and committer of both is harshan.aiyappa (gmail). No trailers.
- **Uncommitted: 42 paths.** 19 tracked files modified (+151 / −55), 23 untracked.
  - The fixes from the first QA pass: accessible names, touch targets, the 404 and error pages, config-shaped fixtures, the SLO constant.
  - The favicon and logo.
  - All the tests: `web/test/*`, `web/e2e/*`, `web/playwright.config.ts`.
  - The documents: `web/README.md`, `docs/decisions/0009-console.md`, `docs/console/integration-gaps.md`, a row in `docs/decisions/README.md`.
  - A `--auth` switch in `web/scripts/local-stack.ts`.
- **Risk:** this folder is a temporary local worktree. The two commits are safe in the repository's object store, but the 42 uncommitted paths exist only here (§8).
- **Scans:**
  - gitleaks 8.30.1 on the 2 commits: no leaks. The same on a copy of the 42 uncommitted paths: no leaks.
  - Attribution: 0 matches in messages or files.
  - No tool-instruction or `.env` files in the branch.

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
- **Gaps:** `docs/console/integration-gaps.md` lists 7, each with the endpoint it would need.

**Status rule used here:** COMPLETED means all of these hold:
- it works against real data for everything the v1.0.0 backend offers;
- its browser tests pass;
- no P1 finding is open against it, whether from a test or from a UI review.

### 4.2 Feature status

| Feature | Status | Evidence | What's missing |
|---|---|---|---|
| Overview | IN PROGRESS | Live: gateway `/health`, Prometheus SLI, request rate, failovers, TTFT, spend. Axe passes in light and dark | UX P1: "Failovers 9" next to "From a fallback 0" reads as a contradiction. Visual P1: the selected range is nearly invisible; empty-state text looks struck through |
| Providers | IN PROGRESS | Live per-provider attempts, TTFT, breaker transitions (Prometheus). Axe passes | Visual P1s (range picker, empty state). A breaker transition has never been shown with real data: no trip was run. Live breaker state is a gap (`breaker-state`) |
| Models | **COMPLETED** | Targets and prices from the config. Axe passes, no console errors | `/v1/models` is a gap. UX P2: the lead text and 390 px columns |
| Routing and failover | IN PROGRESS | Route chains from the config; failovers by reason and method (Prometheus). Axe passes | The same UX P1 (failover vs fallback labels) and the visual P1s. At 768 px a chain connector is orphaned |
| Request logs | **BLOCKED** | Table, server-side filters and paging, URL state all work, but **on fixtures only**. No gateway endpoint reads the ledger (`request-log` gap) | Backend: `GET /v1/admin/attempts`. Also: axe fails (`scrollable-region-focusable`, serious, light and dark); at 1280 the Cost and Took columns are cut off (visual P1) |
| Usage and costs | IN PROGRESS | Live spend and tokens by model and route, on the budget basis (shadow price) | Visual P1s (range picker, empty state). UX P2: spend wording reads like a bill. Per-tenant spend is a gap |
| Budgets and limits | **BLOCKED** | Caps from the config and refusals from Prometheus are live | Remaining balance has no endpoint (`budget-balance`), so the page can't say how close a tenant is to its cap. UX P1: the rate-limit panel points at fixture numbers. Visual P1s |
| API key management | **BLOCKED** | The key builder writes a correctly shell-quoted `npm run keys` command (tested). The revoke builder works. The key list is fixtures only | No key-admin endpoint (`key-admin`). UX P1: "Revoke…" on fixture rows produces a real-looking command for a key that doesn't exist |
| Failover Playground | IN PROGRESS | **A real failover through the real gateway passes E2E:** primary breaks, backup carries on by prefill, and the hand-over is marked | The Stop test didn't run cleanly (ambiguous locator), so Stop isn't verified. Visual P1: on phones and tablets the answer streams below the fold. Never run with keys on |
| Settings | IN PROGRESS | Theme, data sources (live status), config summary, environment variable names | Visual P1: the selected theme option is nearly invisible. UX P2: at 390 px the "why it's down" column is hidden. Writing settings is out of scope by design |
| App shell (sidebar, header, breadcrumbs, palette) | IN PROGRESS | Sidebar, sheet navigation on mobile, breadcrumbs and the skip link work (tests pass) | **The command palette crashes the console** (§5.3, F-01). No `global-error` boundary |
| Responsive design | IN PROGRESS | No sideways scroll on any page at 360, 390, 768 or 1280 (Playwright plus the sweep) | At 360 px the header's menu button is 28 px and the theme button 32 px, under the project's 44 px rule. (They pass WCAG 2.5.8's 24 px minimum.) At 768 the sidebar leaves 512 px for content (visual P2) |
| Dark and light | **COMPLETED** | The switch persists across reloads (test passes). Axe passes on 9 of 10 pages in each theme; the 10th fails for a reason unrelated to theme | — |
| Backend integration | IN PROGRESS | Gateway, Prometheus and config are wired and live. The playground goes through the real gateway | 6 data gaps need gateway endpoints. Keys-on, outage and budget-exhaustion paths are untested against a real backend |
| Authentication and security | IN PROGRESS | Verified today: every port listens on 127.0.0.1; cross-origin POSTs are refused (403) on `/api/playground` and `/api/local-stack/scenario`; no key, token, database or Valkey URL appears in any API response; the security headers are present | **No sign-in** (`console-login` gap; by design, loopback only, ADR 0009 Proposed). **No Content-Security-Policy header.** The playground's key path (auth on) is untested |

**Count:** 2 COMPLETED, 10 IN PROGRESS, 3 BLOCKED, 0 NOT STARTED.

### 4.3 UI role reviews (the project's front-end standard)

Each review ran read-only on today's code and screenshots. **None of their findings has been fixed yet.**

| Role | P1 | P2 | P3 | State |
|---|---|---|---|---|
| UX researcher and UX writer | 3 | 16 | 6 | Report received |
| UI / visual and motion designer | 4 | 12 | 9 | Report received |
| Accessibility (WCAG 2.2 AA) and front-end performance | — | — | — | Still running when this was written |
| Product owner (Harshan) | — | — | — | Hasn't reviewed the console yet |

**The 7 P1s received:**
1. **UX:** "Failovers" and "From a fallback" contradict each other on Overview and Routing.
2. **UX:** "Revoke…" on fixture key rows looks functional but isn't.
3. **UX:** the Budgets rate-limit panel sends the user to fixture numbers.
4. **Visual:** the selected state of every toggle is nearly invisible.
5. **Visual:** empty-state text sits on the backdrop's track lines and looks struck through.
6. **Visual:** the Request log table is cut off at 1280.
7. **Visual:** the Playground's hand-over happens off-screen on phones and tablets.

---

## 5. E2E testing status

### 5.1 What was run, and the results

| Run | When | Result | Evidence |
|---|---|---|---|
| Playwright, full suite. Chromium only; projects desktop (1280×900) and mobile (360×780, touch) | 22 Dec, 16:01 | **26 passed, 6 failed, 0 skipped of 32 (81%)** | local test logs (not committed) |
| Playwright, first full run, before the fixes | 22 Dec, earlier the same afternoon | 4 passed, 27 failed of 31 | Recorded at the time. The full log wasn't kept. The 27 were fixed or re-classified, then re-run as the run above |
| Vitest (unit and component) | 22 Dec, 16:11 | 11 files, **57 of 57** | Re-run for this audit |
| TypeScript (`web`) / ESLint (`web`) | 16:11 | 0 errors / 0 problems | Re-run for this audit |
| TypeScript / ESLint, repository root (v1 code on this branch) | 16:04 | 0 / 0 | `web/` is excluded from both, so v1's CI is unaffected |
| Production build (`next build`) | 16:03 | **PASS.** 21 routes, compiled in 3.3 s, TypeScript clean | local test logs (not committed) |
| Browser sweep: 10 pages × 390 light, 768 dark, 1280 light | 16:08 | 30 page loads, 1,239 requests: **0 HTTP errors, 0 console errors, 0 page errors, 0 sideways scroll.** 85 requests were cancelled by moving to the next page (polling in flight), which is expected | local test logs (not committed) |
| Security checks (curl, lsof) | 16:05 | Loopback binding PASS; cross-origin POST 403 PASS; no secrets in API responses PASS; headers PASS except **no CSP** | §4.2 |
| Command palette and 404 title, real browser | 16:09 | **FAIL:** the palette crashes the app. The 404 page's title is the generic "FailoverLM console" | local test logs (not committed) |

### 5.2 What used real backends, and what used mocks or fixtures

- **Real backends:**
  - **Pages:** gateway `/health`, Prometheus (fed by the local gateway via OTLP), and the gateway config.
  - **Playground failover:** the real v1.0.0 gateway in front of its fake provider, the one the v1 tests use.
  - **Config parity test:** the gateway's own `parseConfig` against the console's reader, on every `config/*.json`.
- **Mocked (MSW), and not evidence of backend integration:** the Vitest tests `prometheus.test.ts`, `http.test.ts` and `api-routes.test.ts`.
- **Fixtures (labelled on screen):**
  - `requests.spec.ts` (the request log);
  - the key list in `keys.spec.ts`.

  The key builder itself uses no fixture.
- **Traffic:** synthetic only, from `traffic.mjs` and the playground. No real provider was called, so no number here is production evidence.

### 5.3 The 6 failing tests

| # | Test | Type | Root cause | Severity |
|---|---|---|---|---|
| F-01 | Command palette opens with Ctrl+K | **Product bug** | `CommandDialog` (`web/components/ui/command.tsx:49-64`) renders the input and list without cmdk's `<Command>` root, so the store is undefined. Error: "Cannot read properties of undefined (reading 'subscribe')". It's in committed code (36cb54b). The palette sits in the layout, above `error.tsx`, so the whole console falls to Next's default error page. Clicking the Search button does the same. An earlier note called this a hydration timing issue; that was **wrong** | **High** |
| F-02, F-03 | Request logs, light and dark: axe `scrollable-region-focusable` (serious) | **Product bug** (WCAG 2.1.1) | The table scrolls sideways at 1280, but its container can't take focus, so a keyboard user can't scroll it | Medium |
| F-04 | 404 page title | **Product bug** (minor) | Server HTML has "Page not found · FailoverLM", but browsers get "FailoverLM console". Streamed metadata isn't applied to a segment-level not-found | Low |
| F-05 | Mobile: every control ≥ 44 px | **Product bug** (project standard) | The coarse-pointer rule keys on `data-slot="button"`. The sidebar trigger is `sidebar-trigger` (28 px) and the theme menu trigger is `dropdown-menu-trigger` (32 px) | Medium |
| F-06 | Playground: Stop ends a stream | **Test bug** | `getByRole("button", { name: "Stop" })` also matches the history entry whose prompt contains "stop". **Stop itself is not verified** | Medium (unverified feature) |

**Were failed tests re-run successfully?** Partly. Of the first run's 27 failures, the ones caused by accessible names, the revoke text, sidebar scoping and the playground toast pass now. The 6 above are open and **haven't been fixed or re-run**, because this audit was asked for and no application code was changed after that.

### 5.4 Not run yet

| Area | Why it matters |
|---|---|
| Keys switched on (`--auth`): 401, 403, 429 with real keys through the console and the playground | The only real check of the key path and its error copy. The local stack's `--auth` switch was added, but has never been run |
| Real outages: stop Prometheus, stop the gateway | Not-connected and error states, checked against a real failure, not a unit test |
| Real budget exhaustion (402) | The Budgets refusal charts with real data |
| Circuit-breaker trip (≥10 calls, ≥50% failing, inside 30 s) | The Providers "breaker changes" panel with real data |
| Firefox and WebKit | Only Chromium has run |
| Real phone or tablet | Only emulated viewports have run |
| Core Web Vitals / Lighthouse | Not measured; the performance review covers this from the code |

---

## 6. QA report status

`FAILOVERLM_E2E_QA_REPORT.md`: **does not exist (PENDING).** It was searched for in Harshan's checkout and in every worktree.

When it's written, it needs:
- the 15 sections of the QA brief;
- PASS / FAIL / BLOCKED / NOT TESTED per scenario;
- the scenario table (expected, actual, status, evidence);
- the counts in §5, labelled as in §5.2.

None of it exists yet, so there are no counts to check.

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
| F-01 | Command palette crashes the console | P0 (v1.1 merge blocker) | OPEN BUG | §5.3; screenshot `ctrl-k-after.png` | Wrap the palette in cmdk's `<Command>`; add `app/global-error.tsx`; re-run `navigation.spec.ts` |
| F-02 | 42 uncommitted v1.1 paths exist only in a temporary folder | P1 | PENDING (needs Harshan) | §2.3 | Commit locally on `feature/v1.1-web` after the secret and attribution scan |
| M-03 | Dependabot alerts and security updates | P1 | PENDING (needs Harshan) | API: disabled | His approval |
| F-03 | Request log table not keyboard-scrollable (WCAG 2.1.1) | P1 | OPEN BUG | Axe, light and dark | Make the container focusable when it overflows, or end the overflow at 1280 (visual P1) |
| F-04 | Header controls under 44 px on touch | P1 | OPEN BUG | `mobile.spec.ts` | Add `sidebar-trigger` and `dropdown-menu-trigger` to the coarse-pointer rule |
| F-05 | Stop in the playground unverified (test locator) | P1 | OPEN (test bug) | §5.3 | Use `exact: true`; re-run |
| F-06 | UX review: 3 P1 findings | P1 | PENDING | §4.3 | Fix the labels, hide fixture-row actions, rewrite the Budgets rate-limit panel |
| F-07 | Visual review: 4 P1 findings | P1 | PENDING | §4.3 | Toggle on-state, empty-state chip, request table breakpoints, playground order |
| F-08 | Accessibility and performance review | P1 | IN PROGRESS | Still running | Read its findings; fix the P1s |
| F-09 | Test keys switched on, end to end (401/403/429, the playground key) | P1 | NOT STARTED | §5.4 | `npm run stack -- --with-stores --auth`, create keys against the local Postgres, run the console with fixtures off |
| F-10 | Test real outages (Prometheus and gateway down) | P1 | NOT STARTED | §5.4 | Stop the local containers and processes, check the not-connected states, restore |
| F-11 | Test real budget exhaustion (402) | P1 | NOT STARTED | §5.4 | Spend tenant `demo`'s `summarise` cap (5,000 µ$) through the playground |
| F-12 | Run the console's checks in CI | P1 | NOT STARTED | `.github/workflows/ci.yml` runs only the root `npm run check` | Add a `web` job: typecheck, lint, Vitest, build. Playwright later |
| F-13 | Decide ADR 0009 (console architecture) | P1 | PENDING (needs Harshan) | Status: Proposed | His review; Accept or change it |
| F-14 | Backend endpoints for the gaps: request-log, key-admin, budget-balance, breaker-state, models, console-login | P1 | **BLOCKED** (needs gateway work and a scope decision) | `docs/console/integration-gaps.md` | Decide whether v1.1 adds operator endpoints to the gateway. Each needs an operator credential first |
| F-15 | Write `FAILOVERLM_E2E_QA_REPORT.md` | P1 | PENDING | §6 | After F-01 to F-11, re-run everything and write it |
| F-16 | 404 page title in browsers | P2 | OPEN BUG | §5.3 | Set the title on the client, or use the root `not-found` |
| F-17 | No Content-Security-Policy header | P2 | OPEN | `curl -I` | Add a CSP in `next.config.ts` and check that charts and fonts still load |
| F-18 | UX P2/P3 (22) and visual P2/P3 (21) | P2 | PENDING | §4.3 | Fix before merge, per the project's front-end standard |
| F-19 | Circuit-breaker trip shown on Providers | P2 | NOT STARTED | §5.4 | Break `primary` before the first token on 10 calls inside 30 s |
| F-20 | Firefox and WebKit runs | P2 | NOT STARTED | §5.4 | Add Playwright projects |
| F-21 | Product-owner review and teach-back walkthrough of v1.1 | P2 | PENDING (Harshan's time) | Never held | Walk through the code and the screens with him |
| F-22 | Handbook chapter for v1.1 | P2 | PENDING (deferred) | No v1.1 chapter | After the console is accepted, then `npm run handbook` |
| M-04 | Private vulnerability reporting and `SECURITY.md` | P2 | NOT STARTED | API: disabled | Turn it on and add a short `SECURITY.md`, on his approval |
| M-05 | Delete the 39 merged branches on GitHub | P2 | PENDING (needs Harshan) | §2.1 | His call; no commits are lost |
| M-06 | Bring Harshan's local `main` up to date (63 behind) | P2 | PENDING (needs Harshan) | §2.2 | `git fetch` then a fast-forward, on his word |
| R6 | Ship post | P2 | **PARKED** (Harshan's) | Checklist R6 | His call; he writes it |

---

## 8. Blockers and risks

1. **Uncommitted work in a temporary folder.** A reboot or a cleanup of the temporary local worktree would lose the 42 uncommitted v1.1 paths. That includes all the tests and the v1.1 documents. The two commits would survive.
2. **A public repo without guards.** Without push protection or a branch rule, one wrong push to `main` (a secret, a force push) is possible and wouldn't be blocked.
3. **Three of the ten console pages are capped by the backend.** The request log, key management and budget balance can't go live until the gateway has operator endpoints and an operator credential. That's gateway work outside the frontend, and a decision ADR 0009 leaves open.
4. **The command palette crash is in committed code.** Any build of 36cb54b has it.
5. **The console isn't in CI.** A change could break `web/` and v1's CI would still be green.
6. **Evidence level.**
   - Everything comes from one machine on loopback, with synthetic traffic and the fake provider: **Project** level, not production.
   - Only Chromium has been tested, and only at emulated sizes.

---

## 9. Completion percentages, and how they were worked out

| Area | % | Calculation |
|---|---|---|
| v1.0.0 release closure | **98%** | `COMPLETION_CHECKLIST.md`: 48 of 49 complete. Only R6 (parked) is open. Re-verified today: R1, R5, R7, the post-tag part of R3, and CI |
| v1.0.0 maintenance | **20%** | The 5 items in `docs/handover.md` "After the release", plus the closing PR: (1) closing PR ✔; (2) secret scanning and push protection ✘; (3) Dependabot ✘; (4) branch rule ✘; (5) old branches ✘. 1 of 5. Not counted: R6 (release, parked), the study phase (Harshan's), `SECURITY.md` (new finding) |
| v1.1 frontend | **47%** | 15 features (§4.2). COMPLETED = 1, IN PROGRESS = 0.5, BLOCKED = 0: (2 × 1 + 10 × 0.5 + 3 × 0) / 15 = 7 / 15. For a sense of scale: 10 of 10 pages are built and 8 read live data, but most are held at IN PROGRESS by an open P1 (a crash, a failing test or a review finding) |
| E2E testing | **43%** | 14 planned areas: Playwright suite, re-run of fixed failures, Vitest, axe, console and network, responsive, real failover, keys on, outages, budget exhaustion, breaker trip, security, production build, other browsers. Run and green = 1: Vitest, console and network, real failover, build (4). Run with failures = 0.5: Playwright, axe, responsive, security/CSP (4). Not run = 0 (6). (4 + 2) / 14 = 43% |
| Documentation and QA reporting | **50%** | 7 documents: `web/README.md` with the library table ✔; integration gaps ✔; this status report ✔; ADR 0009 written but Proposed (0.5); `FAILOVERLM_E2E_QA_REPORT.md` ✘; handbook chapter ✘; v1.1 release notes ✘. 3.5 / 7. Note: everything except this report is uncommitted (§2.3) |

---

## 10. Recommended next steps

1. **Protect the work.** Commit the 42 uncommitted paths locally on `feature/v1.1-web`, after the secret and attribution scan. No push. *(Needs Harshan's OK.)*
2. **Turn on the repo guards** (M-01, M-02, M-03). *(Needs Harshan's OK.)*
3. **Fix the merge blockers and failing tests** (F-01, F-03, F-04, F-05, F-16), then re-run the full Playwright suite until it's green.
4. **Fix the review P1s** (F-06, F-07, and the accessibility/performance P1s when they arrive). Then the P2s, per the project's front-end standard.
5. **Run the remaining real-backend tests:** keys on, outages, budget exhaustion, breaker trip. Then write `FAILOVERLM_E2E_QA_REPORT.md` from those runs.
6. **Add the console to CI** (F-12).
7. **Harshan decides two things:** ADR 0009, and whether v1.1 includes the gateway operator endpoints (F-13, F-14). After that comes the walkthrough (F-21) and the handbook chapter (F-22).

Nothing in this audit was pushed, merged, tagged or deployed. No GitHub setting was changed, and no branch was deleted.
