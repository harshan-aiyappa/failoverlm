# FailoverLM v1.1 console: end-to-end QA report

**Date:** 22 Dec 2026, 16:00–16:50 IST, after the command-palette fix and the browser-test pass.
**Updated:** 22 Dec 2026, 17:00–18:57 IST, after the P1 remediation, its Firefox and WebKit runs and a run against the production build (§16).
**Updated:** 23 Dec 2026, 11:40–12:10 IST, after the four real-backend tests: a breaker trip, budget exhaustion, keys switched on, and gateway and Prometheus outages (§17).
**Updated:** 28 Dec 2026, after five batches of P2 and P3 fixes: structure and accessibility, words, layout, charts, motion and performance (§18).
**Updated:** 28 Dec 2026, after the bento Overview (F-28) and its pre-ship review by the three UI roles (§19).
**Updated:** 29 Dec 2026, after the second review round: the three UI reviews held again on the whole console, and their findings fixed (§20).
**Question this report answers:** is the v1.1 console genuinely usable, and what stands between it and a merge?

Every result below comes from a run against the running console, gateway and stores on this machine,
unless its row says otherwise. Where a test used mocked HTTP or labelled fixtures, the row says so, and
such a test is never counted as evidence of backend integration. Logs and screenshots are kept as local
test logs (not committed); their file names are given so a run can be matched to its log.

---

## 1. Executive summary

- **29 Dec: the second review round (§20).** The three UI reviews, held again on the whole console, found 35 new findings (2 P1, 10 P2, 23 P3). All are fixed, each with a regression test that fails on the code before it. The first full run then found BUG-27 (Disarm didn't cancel an armed break), also fixed. Playwright, four projects: **368 of 368 (11.7 min)** on the development server and **368 of 368 (10.1 min)** on the production build; Vitest **179 of 179**. Harshan set the scope the same day: v1.1 is this console, routing by task difficulty and tools over MCP, and the blocked pages ship as known gaps.
- **23 Dec: the four real-backend areas now pass (§17).** A breaker trip, budget exhaustion, keys switched on, and gateway and Prometheus outages, all through the console against the real gateway. They found 4 bugs, all fixed with tests: Budgets counted skipped attempts as refused requests (BUG-15), and three wording bugs in refusals and outages (BUG-16 to 18). Scenarios: 69 PASS, 0 FAIL, 6 BLOCKED, 4 NOT TESTED. The bullets below are from 22 Dec, with the counts updated.
- **Usable as a local operator view. No review finding is open (29 Dec). Waiting on a push and its first CI run.**
  - The live pages work end to end against the real v1.0.0 gateway and Prometheus. Their numbers match Prometheus exactly (§5, B2 and F1).
  - A real failover runs through the real gateway in the playground, and the page shows where the answer was handed over.
  - **All 13 P1 review findings are fixed** (§16). Each was measured before and after, and each has a regression test. Layout shift is now under 0.1 on every page at 390 and 1280 px, and a nonce-based Content-Security-Policy reports 0 violations in development and production.
  - **What holds the merge:**
    - ~~58 P2 and P3 review findings~~: fixed (§18), and the second round's 35 too (§20);
    - 6 scenarios are blocked by missing gateway endpoints; the pages ship as known gaps (Harshan, 29 Dec);
    - 4 haven't been tested: real devices, LCP and INP, the console's CI job on GitHub, and the root-layout error page (the real-backend four were tested on 23 Dec, §17);
    - ~~36cb54b has to be reworded~~: done on 29 Dec, with his approval; the branch's final tree is unchanged;
    - Harshan's word to push: nothing is pushed until he says so.
- **Automated suites:**
  - Playwright, four projects (Chromium desktop, Chromium phone, Firefox, WebKit; 146 tests): **146 of 146** in each of the last three full runs: two on the development server (18:39, 18:45) and one on the production build with `CI=1` (18:51). 0 skipped, no retries. Earlier in the pass, one intermittent WebKit failure (§16.8).
  - Vitest: **82 of 82** in 16 files, 0 skipped.
  - Typecheck and lint, web and repository root: 0 errors. The root's own test suite, with the stores required: **653 of 653**, 0 skipped.
  - Production build: passes, and the Playwright suite passes against it (T11).
- **Scenarios:** 79 planned. **69 PASS, 0 FAIL, 6 BLOCKED, 4 NOT TESTED** (23 Dec; on 22 Dec, 62 PASS and 11 NOT TESTED).
  - Every scenario that ran passes (69 of 69).
  - Of all planned: **87%** (69 of 79).
  - At 5d1c344 it was 49 PASS and 10 FAIL of 76. The 10 FAILs were the open P1s.
- **Bugs fixed:** 9 product bugs and 3 test defects at 5d1c344 (§7, §9). In the P1 pass, the 13 findings plus 4 bugs and 3 test defects found on the way (§16.6).
- **Open bugs from testing:** 1, low and development-only: a React console error on the 404 page (BUG-10). Its root cause is now known (§16.5).
- **Intermittent failures:** 1. In one of the four full runs after the cross-browser fixes, WebKit's key-builder test timed out on its Copy click. It has passed in every logged run since: 24 times in WebKit, including 20 in a row on its own and the three later full runs. The root cause isn't determined, because that run's trace wasn't kept. The test is unchanged (§16.8).

## 2. Application version, branch and commit

| Item | Value |
|---|---|
| Gateway (backend) | FailoverLM v1.0.0. Tag `v1.0.0` → 1720599, unchanged on `main` (deb7141) |
| Console (frontend) | `web/`, package `failoverlm-console` 0.1.0, Next.js 16.5.3, React 19 |
| Branch | `feature/v1.1-web`, local only, never pushed |
| Commits tested | 1f92a0b, 36cb54b and c1394c4, plus the fixes in 5d1c344 (this report's first version). §16: the P1 remediation on top of 5d1c344, in the commit that adds it |
| Remote checked | `main` deb7141 and tag object d1c4953 on GitHub, unchanged (`git ls-remote`) |

## 3. Testing environment and tools

- **Machine:** one macOS laptop. Everything is on loopback (127.0.0.1).
- **Ports:** 51300–51323, chosen to stay clear of the developer's own gateway and stores.
- **Services under test:**

  | Service | Port | What it is |
  |---|---|---|
  | Console | 51300 | `next dev`. Production build checked separately on 51304 at 5d1c344; in §16, `next start` on 51300, as CI runs it |
  | Gateway | 51301 | The v1.0.0 code, via `web/scripts/local-stack.ts --with-stores` |
  | Fake provider | 51302 | The same fake upstream model the v1 tests use |
  | Local-stack control | 51303 | Lets a test break the next answer |
  | Valkey | 51310 | Budget counters (Docker) |
  | Postgres | 51311 | Ledger and keys (Docker) |
  | Prometheus | 51321 | Metrics, fed by the gateway over OTLP (51323) |

  Grafana (51320) and Tempo (51322) were up but not tested.
- **Data:**
  - Traffic is synthetic only: the playground and the stack's traffic script.
  - No real provider was called, so no number here is production evidence. The answer text is the fake provider's canned text.
  - Cost is the gateway's **shadow price** (config price × real token counts), not a bill.
  - `FAILOVERLM_CONSOLE_FIXTURES=1`: the request log and the key list show **labelled** synthetic rows, because v1.0.0 has no endpoint for them.
- **Tools:**
  - Playwright 1.66.1 with Chromium; from §16, also Playwright's builds of Firefox (Gecko) and WebKit. They aren't Firefox or Safari on real devices.
  - `@axe-core/playwright` with the WCAG 2.0/2.1/2.2 A and AA tags.
  - Vitest with React Testing Library and jsdom.
  - MSW: mocked HTTP in 3 unit-test files only.
  - `curl` and `lsof` for the security checks.
  - Prometheus' HTTP API for checking the numbers.
  - Scripted Chromium runs for the sweep and the history checks.
- **Viewports:**
  - 360×780 touch (Playwright mobile project);
  - 390 touch, light (phone);
  - 768 touch, dark (tablet);
  - 1280 light and dark (desktop).

## 4. Pages and features tested

All 10 pages, plus the shell:

- **Pages:**
  - Overview
  - Providers
  - Models
  - Routing and failover
  - Request logs (labelled fixtures)
  - Usage and costs
  - Budgets and limits
  - API keys (key list on labelled fixtures; the command builders are real)
  - Failover playground
  - Settings
- **Shell:** sidebar, mobile navigation sheet, header, breadcrumbs, command palette, theme, 404 page, error pages.

**What each page reads:** only the gateway's HTTP API, Prometheus' HTTP API, and the gateway's JSON config with secrets left out. Writing settings is out of scope by design: the console shows the config and doesn't change it.

## 5. Test scenarios and results

**Data label** says what a result rests on:
- **Real:** the running gateway, Prometheus or config.
- **Fixture:** labelled synthetic rows.
- **Mock:** MSW or jsdom.
- **Static:** reading the code or the build.

**Log and file names:**
- `e2e-run5.txt`: the full Playwright run at 16:36.
- `sweep-2`: the browser sweep at 16:37 (30 page loads, 1,299 requests).
- `history-check`: the back, forward and refresh script.
- `sec-check`: the security checks.

### A. Application access

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| A1 | Every page loads, light and dark | Heading shown, no console or page errors | 10 pages × 2 themes load with their h1 and no errors | PASS | `pages.spec.ts` (20 tests), e2e-run5 | Real; fixtures on 2 pages |
| A2 | Sidebar navigation | Current page marked; links navigate | Marked and navigates | PASS | `navigation.spec.ts` › sidebar | Real |
| A3 | Responsive layout and mobile navigation | Sheet opens on a phone; nothing scrolls sideways | Sheet opens; 0 sideways scroll at 360, 390, 768 and 1280 | PASS | `mobile.spec.ts`; sweep-2 (overflow 0) | Real |
| A4 | Dark and light | Switch applies and survives a reload | Applies and persists | PASS | `navigation.spec.ts` › theme | Real |
| A5 | Refresh keeps the page's state | Range and request-log filters survive a reload | `?range=6h` survives; `/requests?outcome=broken&page=1` reloads on page 2 with 22 rows, all "broke" | PASS | `navigation.spec.ts` › range picker; history-check | Real; fixture rows for the log |
| A6 | Browser Back and Forward | Back and Forward move between pages | Models → Providers → Overview, and Forward again; a fast double Back also lands right | PASS | history-check; history probe | Real |
| A7 | Unknown address | A 404 inside the console, with a title and a way back | "Page not found", title "Page not found · FailoverLM", "Go to Overview" works | PASS | `navigation.spec.ts` › 404 | Real |
| A8 | A failure in the console layout | The console's own error page, not the framework's | With the palette bug put back on purpose, `app/error.tsx` showed "This page didn't load" with Try again; the fix was then restored | PASS | One-off manual run, 16:22; not repeatable without breaking the code | Real |
| A9 | A failure in the root layout | `app/global-error.tsx` renders | Not triggered: it needs a crash in the root layout | NOT TESTED | — | — |

### B. Dashboard (Overview)

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| B1 | Overview loads with live data | Gateway health, Prometheus, config connected | All three "connected"; tiles and charts filled | PASS | `pages.spec.ts`; screenshot `palette-1280-dark-search.png` (background) | Real |
| B2 | Numbers come from the backend | Each tile equals Prometheus for the same window and time | 6h window: requests 37 = 37, good ratio 1 = 1, failovers 13 = 13, spend $0.002445 = 0.002445, p95 7,768.7 ms = 7,768.7 ms. Fallbacks: no series in Prometheus, shown as "no data" | PASS | Console `/api/metrics/overview` vs `/api/v1/query` at the same `time` | Real |
| B3 | Charts render, with a table view | Every chart draws, and its table view is readable | 16 chart tables switched on across 5 pages; axe 0 violations | PASS | sweep-2 (axe on table views) | Real |
| B4 | Charts have a correct text alternative | Each chart's accessible name is its label | **Was FAIL:** ECharts overwrote every name with generated text full of raw millisecond timestamps. **Now:** each name is a summary written from the chart's data; 0 of 4 generated by the library (§16, P1-9) | PASS | `review-fixes` › P1-9; `describe.test.ts` | Real |
| B5 | Loading, empty, not-connected, missing-endpoint and error states | Each state explains itself; error has a retry | All five render as designed | PASS | `components.test.tsx` › DataState | Mock (jsdom, component level) |
| B6 | Loading doesn't shift the layout (CLS < 0.1) | Skeletons the shape of the content | **Was FAIL:** CLS 0.56 on Overview at 390 px in the review; 0.428 on API keys in the baseline. **Now:** worst 0.044 (Settings, 390 px); every page under 0.1 at 390 and 1280 (§16, P1-13) | PASS | `review-fixes` › P1-13 (measured in development; the shifts are geometry) | Real |
| B7 | A real outage (Prometheus or gateway down) | "Not connected" states, no crash | Gateway stopped: all 10 pages load in under 2 s with 0 errors; Overview and Settings say "connection refused (is it running?)"; a playground send explains it. Prometheus refusing, then accepting and never answering: config-backed parts still render; each metric panel shows its error and Try again (after the 8 s query limit when hung). Two wording bugs fixed (BUG-17, BUG-18) | PASS | §17.4; `gwdown`, `promrefused`, `promhung` | Real |
| B8 | API failures handled in the console's routes | Not connected without Prometheus; unknown views refused | Not-connected envelope returned; unknown view `nope` → 404 | PASS | `api-routes.test.ts`; `curl /api/metrics/nope` → 404 | Mock (MSW) plus Real |

### C. Providers

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| C1 | Provider list and per-provider metrics | Providers from the config, attempts and TTFT from Prometheus | Shown, no errors, axe clean | PASS | `pages.spec.ts`; sweep-2 | Real |
| C2 | Live provider and breaker status | Current breaker state per target | No gateway endpoint (`breaker-state`); the page says so | BLOCKED | `docs/console/integration-gaps.md` | — |
| C3 | Provider models and prices | Same as the gateway reads them | The console's reader equals the gateway's own `parseConfig` on every `config/*.json` | PASS | `config-parity.test.ts` | Real (gateway parser, real files) |
| C4 | An unavailable provider shown on Providers | A breaker trip appears in "breaker changes" | Providers after a trip: Skipped 4; "Attempts by result" shows primary · skipped_circuit_open 4; "Circuit breaker changes" shows fake · primary · closed → open 1, then half_open → closed after the cool-down | PASS | §17.1; `breaker-providers`, `breaker-recovered-providers` | Real |

### D. Routing and failover

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| D1 | Routing configuration loads | Route chains from the config | Shown, axe clean in both themes | PASS | `pages.spec.ts` | Real |
| D2 | Provider priorities in order | Chain order equals the config's | Equal (same parser as the gateway) | PASS | `config-parity.test.ts`; page load | Real |
| D3 | Failover through the real gateway | Primary breaks, backup carries on, the page shows where | "→ fake/backup", "the connection dropped; carried on by prefill", hand-over mark, "Failovers 1" | PASS | `playground.spec.ts` › broken answer | Real gateway, fake provider |
| D4 | A failed provider request is handled | Run continues on the backup; an error event ends a run as failed | Both | PASS | `playground.spec.ts`; `playground.test.ts` | Real plus unit |
| D5 | Retry and circuit breaker | A breaker trip after ≥10 calls with ≥50% failing inside 30 s | 12 scripted connection resets on primary, 16 requests: all 16 answered by backup; the breaker opened after the 12th failure, skipped primary 4 times, and closed again on the first request after its 30 s cool-down | PASS | §17.1; gateway log; Prometheus | Real |
| D6 | Failover counts read consistently | "Failovers" and "From a fallback" don't contradict | **Was FAIL:** "Failovers 9" beside "From a fallback 0" read as a contradiction. **Now:** "Mid-answer failovers" and "Fallbacks", each defined (§16, P1-1) | PASS | `review-fixes` › P1-1 | Real |

### E. Request logs

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| E1 | Logs load from the gateway's ledger | Real attempts, newest first | No endpoint reads the ledger (`request-log`) | BLOCKED | integration gaps | — |
| E2 | Search, filters and paging | Filtered and paged on the server, state in the URL | Outcome filter, next page and clear all work; every row matches the filter | PASS | `requests.spec.ts` | **Fixture** (labelled on screen) |
| E3 | Request details are accurate | Details equal the ledger row | Can't be compared without real rows | BLOCKED | — | — |
| E4 | The table can be scrolled by keyboard | Scrolling container is focusable and named | Focusable region "Attempts" with a focus ring; axe clean | PASS | `pages.spec.ts`; sweep-2 | Fixture |
| E5 | All columns visible at 1280 | No cut-off columns on desktop | **Was FAIL:** 80 px past the edge, Cost and Took among them. **Now:** 0 px (§16, P1-6) | PASS | `review-fixes` › P1-6 | Fixture |

### F. Usage, cost and budgets

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| F1 | Usage and spend match the backend | Console equals Prometheus for the same window and time | 1h window: spend $0.000674 = 0.000674; output tokens 986 = 986; input 509 = 509 | PASS | Console `/api/metrics/usage` vs `/api/v1/query` | Real |
| F2 | Budget caps | Caps as the config sets them | Shown from the config | PASS | `pages.spec.ts`; `config-parity.test.ts` | Real |
| F3 | Remaining balance and a near-cap warning | Spent, held and left per tenant | No endpoint (`budget-balance`); the page explains the gap | BLOCKED | integration gaps | — |
| F4 | Real budget exhaustion (402) | Refusals charted, page warns | demo/summarise drained to its 402. Gateway 402s 5 = Prometheus 5 = the console's "Requests refused" 5, after a fix: it showed 15 because it counted skipped attempts (BUG-15). The playground's 402 message is rewritten (BUG-16). Another feature of the same tenant still answers | PASS | §17.2; `budget`, `pg-402`; `budgets-view.test.tsx` | Real |
| F5 | Missing data is handled safely | No NaN or invented zero | NaN and infinities become "no data"; Fallbacks shows "no data" when Prometheus has no series | PASS | `prometheus.test.ts` › toNumber; B2 | Mock plus Real |
| F6 | Rate-limit panel | Points at real limits | **Was FAIL:** pointed at fixture numbers. **Now:** explains per-key limits and the missing endpoint, and gives v1.0.0's `npm run keys -- list` command (§16, P1-3) | PASS | `review-fixes` › P1-3 | Real (no fixture) |

### G. API key management

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| G1 | Key builder: validation, a safe command, copy | Bad tenant refused; command shell-quoted; copied | "Acme" refused (lower case only); `--label 'it'\''s ours; rm -rf ~'` quoted; clipboard holds the command | PASS | `keys.spec.ts`; `key-command.test.ts` | Real (no fixture) |
| G2 | Revoke builder | **Changed requirement (§16.3):** a typed prefix builds the revoke command; fixture rows offer no Revoke; a gateway row's Revoke fills the form | All three | PASS | `keys.spec.ts`; `keys-view.test.tsx` | Real builder; component test for gateway rows |
| G3 | Key list from the gateway | Real keys (prefix, tenant, state) | No endpoint (`key-admin`) | BLOCKED | integration gaps | — |
| G4 | Fixture rows are clearly not real keys | Actions on fixture rows can't be mistaken for real ones | **Was FAIL:** "Revoke…" on a fixture row built a real-looking command for a key that doesn't exist. **Now:** fixture rows have no actions column (§16, P1-2) | PASS | `keys.spec.ts`; `keys-view.test.tsx` | Fixture |
| G5 | Secrets are never exposed | No key, token, database or Valkey URL in any response, page or console | 0 matches in all 9 API responses for full keys, `postgres://`, `redis://`, `sk-…`, provider key names, `apiKey`, `password`; 0 console errors on any page | PASS | sec-check; sweep-2 | Real |
| G6 | Keys switched on (401, 403, 429) | Clear errors through the console and the playground | 12 cases through the playground: no key 401, malformed key refused by the form, unknown 401, revoked 401, wrong route 403, tenant mismatch 403, unknown tenant 403, rate limit 429 with its wait, over-budget 402; valid keys answer. Four messages rewritten so each names the field to change (BUG-16) | PASS | §17.3; `keyson`, `keyson2` | Real |

### H. Failover playground

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| H1 | Send a request | Streams to "Answer complete" | Completes | PASS | `playground.spec.ts` | Real gateway, fake provider |
| H2 | Provider selection and fallback | Shows which model carried on and why | From, to, reason and method shown | PASS | `playground.spec.ts` | Real |
| H3 | Stop a stream | Stops part way and says so | "Stopped here" | PASS | `playground.spec.ts` › stop | Real |
| H4 | Errors described accurately | Gateway outcomes in plain words; 429 with its wait; no gateway → 502 | All three | PASS | `playground.test.ts`; `api-routes.test.ts` | Unit plus Mock |
| H5 | Can't disturb other traffic | Talks only to the loopback gateway; refuses other sites; break controls only with a local stack | Loopback only; cross-origin POST 403; scenario refused without a local stack | PASS | sec-check; `api-routes.test.ts` | Real plus Mock |
| H6 | The hand-over is visible on a phone | Failover note in view while streaming | **Was FAIL:** the answer started at 1,035 px on a 900 px screen. **Now:** on screen at 390 and 768 (§16, P1-7) | PASS | `review-fixes` › P1-7 | Real |
| H7 | Playground with a key (auth on) | Key held in memory and forwarded | Forwarded: the gateway applied each key's tenant, routes and rate. Held in memory only: the console writes no key to browser storage, and the field is a password input | PASS | §17.3; `keyson` | Real |

### I. Settings and user experience

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| I1 | Forms and validation | Field errors shown; bad bodies refused | Key form errors shown; bad POST bodies → 400 | PASS | `keys.spec.ts`; sec-check | Real |
| I2 | Toasts | Copy confirms | "Copied" shown | PASS | `keys.spec.ts` | Real |
| I3 | Command palette | Opens by Ctrl+K and by the Search button; filters; arrow keys move; Enter selects; Escape closes; focus returns; no errors | All, plus navigation to Budgets and switching to dark | PASS | `navigation.spec.ts` › palette; screenshots `palette-1280-dark-search.png`, `palette-390.png` | Real |
| I4 | Selected toggle state is visible | The chosen option stands out | **Was FAIL:** 1.06–1.16:1. **Now:** 17.69:1 light, 15.18:1 dark (§16, P1-4) | PASS | `review-fixes` › P1-4 | Real |
| I5 | Touch targets ≥ 44 × 44 px | Every visible control on every page, on touch | All pass at 360 px; palette box 44 px on touch | PASS | `mobile.spec.ts`; phone palette check | Real |
| I6 | Mobile and tablet usable | No sideways scroll; navigation reachable | Yes at 360, 390 and 768 | PASS | `mobile.spec.ts`; sweep-2 | Real |
| I7 | Motion can be stopped (WCAG 2.2.2) | A control that stops endless animation, and remembers the choice | "Reduce motion" in the header menu, the palette and Settings: 15 endless animations → 0; kept after a reload (§16, P1-12) | PASS | `review-fixes` › P1-12 | Real |

### T. Technical checks

| ID | Check | Result | Status | Evidence |
|---|---|---|---|---|
| T1 | Playwright, full suite | **At 5d1c344:** 32 passed (Chromium). **Now:** 146 tests in four projects. **146 of 146** in each of the last three full runs (18:39 and 18:45 on the development server, 18:51 on the production build with `CI=1`). Earlier in the pass: 145 of 146 once (WebKit, intermittent, §16.8). | PASS | §16.8, §16.9 |
| T2 | Vitest | **Now:** 16 files, 82 passed, 0 skipped (was 12 files, 63). **Mocked:** `prometheus.test.ts`, `http.test.ts`, `api-routes.test.ts` (MSW); components in jsdom, among them `plot-heights.test.tsx` (seeded query cache, no network) | PASS | vitest-final |
| T3 | TypeScript and ESLint | `web`: 0 and 0. Repository root (v1 code on this branch): 0 and 0 | PASS | 18:56 (`web`); 18:46 (root) |
| T4 | Production build | Compiled, TypeScript clean, 21 routes, with the CSP proxy | PASS | ci-build |
| T5 | Automated accessibility (axe, WCAG 2.2 AA) | 0 violations: 10 pages × 2 themes in Chromium, Firefox and WebKit, plus 3 viewports with every chart table switched on, on the production build | PASS | `pages.spec.ts`; sweep-final |
| T6 | Manual accessibility review (WCAG 2.2 AA): no P1 open | **Was FAIL** (7 P1s open). **Now:** all 7 fixed, each closed with a measured check (§16). Its 10 P2 and 5 P3 are still open, and the review hasn't been held again on the fixed console | PASS | §16 |
| T7 | Browser console and network | Production build: 30 loads, 1,275 requests: 0 HTTP ≥ 400, 0 failed, 0 console or page errors. 7 polls cancelled by leaving a page (expected). The 404 page logs one development-only React error (BUG-10) | PASS | sweep-final; 404 probe in dev and production |
| T8 | Firefox and WebKit | **Was NOT TESTED.** **Now:** Firefox 48 of 48 and WebKit 48 of 48 in each of the last three full runs, the production build included. Playwright's builds at 1280 × 900, not real browsers. The first run found BUG-12, BUG-13, TD-5 and TD-6, all fixed (§16.6) | PASS | §16.8 |
| T9 | Real phone or tablet | Not run (emulated only) | NOT TESTED | — |
| T10 | LCP and INP | Not measured (CLS is B6) | NOT TESTED | — |
| T11 | Playwright against the production build, as CI runs it | `CI=1`: `next start`, the strict production policy, all four projects: **146 of 146** in 5.5 min. HTML report written | PASS | ci-e2e |
| T12 | The console's CI job on GitHub Actions | Not run: the branch has never been pushed (§16.7) | NOT TESTED | — |

### S. Security and reliability

| ID | Check | Result | Status | Evidence |
|---|---|---|---|---|
| S1 | Listens on loopback only | All 10 ports bound to 127.0.0.1 | PASS | `lsof` |
| S2 | Cross-site requests refused | POST from another origin to `/api/playground` and `/api/local-stack/scenario` → 403 | PASS | sec-check |
| S3 | Bad input refused | Bad JSON bodies → 400; unknown metric view → 404; oversized bodies refused | PASS | sec-check; `http.test.ts` |
| S4 | Unsafe user input | Shell quoting can't be broken out of; tenant names held to the gateway's pattern | PASS | `key-command.test.ts`; `keys.spec.ts` |
| S5 | Security headers | `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` present | PASS | `curl -I` |
| S6 | Content-Security-Policy | **Was FAIL** (no CSP). **Now:** a nonce-based policy on every page; 0 violations over 22 loads and 4 flows, in development and in the production build (§16.4) | PASS | `review-fixes` › CSP; `csp.test.ts`; CSP check |
| S7 | Console sign-in | None; the console relies on loopback only (`console-login` gap, ADR 0009 Proposed) | BLOCKED | integration gaps |
| S8 | Cross-tenant leakage through the console | With keys on: a key can't be used as another tenant (403 tenant_mismatch); demo's spent cap refused only demo; no test key appears in any log or state file (0 of 179 files); no console page shows per-tenant data yet | PASS | §17.3 |
| S9 | Failed or excessive requests | 0 failed requests in the sweep. Polling load is a review P2 | PASS | sweep-2 |

## 6. Counts

| Group | Scenarios | PASS | FAIL | BLOCKED | NOT TESTED |
|---|---|---|---|---|---|
| A Access | 9 | 8 | 0 | 0 | 1 |
| B Dashboard | 8 | 8 | 0 | 0 | 0 |
| C Providers | 4 | 3 | 0 | 1 | 0 |
| D Routing and failover | 6 | 6 | 0 | 0 | 0 |
| E Request logs | 5 | 3 | 0 | 2 | 0 |
| F Usage, cost, budgets | 6 | 5 | 0 | 1 | 0 |
| G API keys | 6 | 5 | 0 | 1 | 0 |
| H Playground | 7 | 7 | 0 | 0 | 0 |
| I Settings and UX | 7 | 7 | 0 | 0 | 0 |
| T Technical | 12 | 9 | 0 | 0 | 3 |
| S Security | 9 | 8 | 0 | 1 | 0 |
| **Total** | **79** | **69** | **0** | **6** | **4** |

- **Pass rate:** 100% of the scenarios that ran (69 of 69); 87% of all planned (69 of 79). That isn't coverage: untested and blocked areas are listed, not estimated.
- **Since 22 Dec** (62, 0, 6, 11): the seven real-backend scenarios (B7, C4, D5, F4, G6, H7, S8) moved from NOT TESTED to PASS (§17). The four left need a real device (T9), a field measurement of LCP and INP (T10), a push (T12) or a deliberate crash in the root layout (A9).
- **Since 5d1c344** (76 scenarios: 49, 10, 6, 11): the 10 FAILs are PASS, T8 moved from NOT TESTED to PASS, and three scenarios are new: I7 and T11 (PASS) and T12 (NOT TESTED).
- **Automated tests:**
  - Playwright: 146 per run, 0 skipped. Chromium 50 (desktop 48, phone 2), Firefox 48, WebKit 48. Results per run in §16.9.
  - Vitest 82 passed, 0 failed, 0 skipped.
- **Fixture-based browser tests:** `requests.spec.ts` and the second test in `keys.spec.ts`, in each project that runs them. Every other browser test reads the real gateway, Prometheus or config.
- **Playwright run history:** at 5d1c344 in the table below; for the P1 pass in §16.9.

  | Run | Result | What changed |
  |---|---|---|
  | First run | 4 of 31 | Before the first QA fixes |
  | 16:01 | 26 of 32 | — |
  | 16:24 | 31 of 32 | Palette fixed; one new assertion was wrong |
  | 16:31 | 32 of 32 | — |
  | 16:36 | 32 of 32 | After the last palette and touch-size changes |

## 7. Bugs discovered

**Product bugs:**

| ID | Bug | Where | Severity | State |
|---|---|---|---|---|
| BUG-01 | Opening the command palette (Ctrl+K or Search) crashes the whole console | `components/ui/command.tsx`, `components/console/command-palette.tsx` | High | Fixed |
| BUG-02 | A crash in the console layout falls to the framework's bare error page | `app/(console)/error.tsx` sits inside the layout it should cover | Medium | Fixed |
| BUG-03 | Scrolling tables can't be reached by keyboard (WCAG 2.1.1): request log, chart table views, narrow tables | `components/ui/table.tsx`, `components/charts/chart-card.tsx` | Medium | Fixed |
| BUG-04 | The 404 page's title is the generic "FailoverLM console" in browsers | `app/(console)/not-found.tsx` | Low | Fixed |
| BUG-05 | Header controls under 44 px on touch: menu 28 px, theme 32 px, logo link | `app/globals.css`, `site-header.tsx` | Medium | Fixed |
| BUG-06 | Palette search ranks unrelated pages first: "dark" put "Routing and failover" on top | `command-palette.tsx` (cmdk fuzzy filter) | Medium | Fixed |
| BUG-07 | While searching, a weaker match in an earlier group outranks a better one | cmdk group ordering | Low | Fixed |
| BUG-08 | The palette's search box is 32 px tall on phones | `components/ui/command.tsx` | Medium | Fixed |
| BUG-09 | Closing the palette drops focus to the page body (WCAG 2.4.3) | `components/ui/command.tsx` | Medium | Fixed (palette). The mobile sheet's half is fixed too (§16, P1-8) |
| BUG-10 | The 404 page logs "Encountered a script tag while rendering React component" | `next-themes` 0.4.6 with React 19 on the 404 path | Low (P3) | Open: development only. Root cause found (§16.5) |
| BUG-11 | With a strict CSP, every page of the production build reports a violation | zod 4's `Function("")` probe (`lib/contracts.ts`) | Medium | Fixed (§16.4). Found by the new policy, so no user saw it |
| BUG-12 | In WebKit, Request logs, API keys and Settings fail to hydrate: the server writes "22 Dec, 17:26:07", WebKit "22 Dec at 17:26:07" | `lib/format.ts` `timestamp()`; key ages in `keys-view.tsx` | Medium | Fixed (§16.6). Introduced by this pass's server rendering, caught by the first WebKit run, before any commit |
| BUG-13 | In Safari, closing the command palette after clicking Search drops focus to the page, not the button | `command-palette.tsx` (`CommandTrigger`) | Low | Fixed (§16.6). Found by the first WebKit run |
| BUG-14 | On a quiet gateway, a chart's empty state is shorter or taller than its loading placeholder, so the page still shifts | `empty-plot.tsx` and the five chart pages | Low | Fixed (§16.6). Found reviewing the diff; the layout-shift test missed it because the local stack always has traffic |
| BUG-15 | Budgets' "Requests refused" counted skipped attempts, one per target on the route: 5 refused requests showed as 15 | `lib/server/prometheus.ts`, `budgets-view.tsx` | Medium | Fixed (§17.2). Found by the real budget test |
| BUG-16 | Playground refusals: a 402 gave the reset time twice (once as a raw ISO time) and every skipped target; a refused key read like a missing one; "1 requests a minute"; a tenant mismatch named a header the person never typed | `lib/playground.ts`, `use-runner.ts` | Low | Fixed (§17.3) |
| BUG-17 | With the gateway down, the playground said "No model could answer: the gateway is connection refused", though no model was tried | `app/api/playground/route.ts`, `lib/playground.ts` | Low | Fixed (§17.4) |
| BUG-18 | A metric panel said "Prometheus answered with an error" when Prometheus refused the connection or never answered | `components/console/data-state.tsx` | Low | Fixed (§17.4) |
| BUG-19 | A line chart's tooltip gave the wrong time: a point from 28 Dec, 13:04 read "May 24, 07:30 PM". The time axis already gives milliseconds, and the tooltip multiplied by 1000 again | `components/charts/time-series.tsx` | Medium | Fixed (§18.5) |
| BUG-20 | A y-axis could repeat its labels ("1/min" three times, then "0/min" three times on Usage): the rate format rounded close ticks to the same text. Four pages each had their own rate format | `lib/format.ts` `perMinute`, four views | Low | Fixed (§18.5) |
| BUG-21 | The dots that mark a lone point on a line (visual-24, §18.5) never drew in a browser. They are a scatter series, and the scatter chart wasn't registered with ECharts, which drops an unregistered series type without an error in a production build. The batch 4 test checked only the option | `components/charts/echarts-setup.ts` | Low | Fixed (§18.6) |
| BUG-22 | Providers: the cards grew 27.5 px when their attempt counts arrived, moving everything below (layout shift up to 0.022). The loading row had no hint under "Skipped"; the loaded one does, on two lines | `app/(console)/providers/providers-view.tsx` | Low | Fixed (§18.6) |
| BUG-23 | Settings: the data sources table widens its columns when the status check answers ("checking" becomes "connected", "—" becomes the address), a layout shift of 0.017 in about half of loads. Not the fonts: the same with the mono files blocked. Under 0.1, so every page still passes | `app/(console)/settings/settings-view.tsx` | Low | Fixed (§20): the table keeps fixed column widths |
| BUG-24 | The outcome "abandoned" (a caller that gave up before any of its answer arrived, which counts as bad for the SLI) was shown as the machine word: it was missing from the plain names | `lib/labels.ts` | Low | Fixed (§19) |
| BUG-25 | When a page's data arrived, `DataState` threw its content away and built it again (the loading state and the data put it at different places in the tree), so Overview's cells played their entrance twice and its charts started over | `components/console/data-state.tsx` | Low | Fixed (§19) |
| BUG-26 | With wider text spacing at 320 px, a tile's value was cut off: "$0.0029" in a 104 px box, by `truncate` (WCAG 1.4.12) | `components/console/stat-tile.tsx` | Low | Fixed (§19) |
| BUG-27 | The playground's Disarm didn't cancel an armed break: the next answer still broke. The fake provider queues scripted answers per model, and the local stack's control port added the disarm (and any second arm) to the end of the queue | `web/scripts/local-stack.ts` | Medium | Fixed (§20): arming or disarming replaces what was scripted. Found by the second review round's first full run |

**Test defects:**
- **TD-1:** the Stop test's locator also matched a history entry whose prompt contains "stop". Fixed; Stop is now verified.
- **TD-2:** a new palette assertion looked for the page heading by role while the modal hid it from the accessibility tree. Fixed.
- **TD-3:** a new palette assertion looked for the Search button in a `banner` landmark that doesn't exist. Fixed; the missing landmark is review P2 "landmarks and headings".
- **TD-4:** two jsdom stubs added for the P1 tests broke the 5 Vitest files that run in Node. Caught by the full run and fixed (§16.6).
- **TD-5:** the key-builder and playground tests typed into forms that are now in the server's HTML before React had taken the page over, so validation never saw the first value. WebKit, slower to hydrate in development, showed it. The tests now wait for the page to settle first, as the palette test already did (§16.6).
- **TD-6:** Playwright can grant clipboard permissions only in Chromium. Chromium still reads the real clipboard back; Firefox and WebKit check what the page hands to `navigator.clipboard.writeText` (§16.6).
- **TD-7:** two of the second review round's new tests passed on the old code: VIS2-2 scrolled to the link, which the old sheet allowed too, and A11Y2-8 skipped itself by looking for the very status it checks. The old-code check caught both; each now fails before its fix (§20.5).
- **TD-8:** the first full run after the second review round's fixes failed the playground's failover test: earlier targeted runs had left breaks queued in the fake provider (BUG-27), so the test's own break came second. Fixed with BUG-27; the run was stopped and repeated on a fresh stack.

**Environment failures:** none. Every failure reproduced and had a cause in code or in a test.

## 8. Root-cause analysis

- **BUG-01.**
  - **Cause:** `CommandDialog` rendered `CommandInput` and `CommandList` without cmdk's `<Command>` root. Their store was undefined: "Cannot read properties of undefined (reading 'subscribe')".
  - **Why it took the whole console down:** the palette lives in the console layout, above `(console)/error.tsx`, and there was no root error boundary. So the framework's default error page replaced everything.
  - An earlier note called this a hydration timing issue. That was wrong.
- **BUG-02.** A segment's `error.tsx` covers that segment's pages, not its layout. A crash in the layout needs a boundary one level up (`app/error.tsx`), and a crash in the root layout needs `app/global-error.tsx`.
- **BUG-03.** Wide tables scroll sideways inside a container that can't take focus, so keyboard users can't scroll them. Two wrappers each had `overflow-x-auto`, so the inner one never scrolled and the outer one had no name.
- **BUG-04.** Metadata is streamed; a segment-level not-found's `metadata` title reaches the server HTML but isn't applied in the browser.
- **BUG-05.** The coarse-pointer size rule keyed on `data-slot="button"`. The sidebar trigger and the dropdown trigger have their own slots.
- **BUG-06.** cmdk's default filter is fuzzy over the label and keywords joined into one string. "dark" matched "Routing and failover routes continuation prefill fallback" by letters spread across words: d in "and", a and r in "failover", k in "fallback". That scored high enough to rank Routing first.
- **BUG-07.** cmdk 1.1.1 re-sorts groups by looking them up with `data-value=encodeURIComponent(groupId)`. The group markup carries the heading instead, so groups keep source order.
- **BUG-08.** The search box takes a fixed `h-8!` class in a utilities layer, which a later unlayered rule can't override.
- **BUG-09.** Radix returns focus to the dialog's trigger, but the palette has no Radix trigger (it's opened by a shortcut or a separate button), so the ref is null.
- **BUG-10.**
  - `next-themes` renders an inline `<script>` to set the theme before paint. React 19 warns when it renders that element in the browser instead of hydrating it from server HTML, which happens on the 404 path in development.
  - The production build logs nothing but the browser's own note of the 404 status. The theme is still right, because the server HTML's script already ran.
  - Under the new CSP, the browser-made copy carries no nonce, but it never runs, so no violation is reported (§16.5).
- **BUG-11.** zod 4 checks once whether it may compile parsers, by calling `Function("")`. Without `'unsafe-eval'` the browser refuses and reports it. The console's payloads are small, so the plain parser is enough: `z.config({ jitless: true })`.
- **BUG-12.** `Intl.DateTimeFormat` joins date and time with each engine's own locale data, and Node's and WebKit's differ. Once a page is rendered on the server, the browser's text must match it exactly. Key ages ("3 days ago") had the same weakness: each side measured from its own clock.
- **BUG-13.** Safari doesn't focus a button when it is clicked, so when the palette opened, nothing had focus to return to.
- **BUG-14.** Each page sized its loading placeholders to the charts, but the empty states kept one fixed height (128 or 160 px) against 240 px placeholders; Budgets had the reverse (a 128 px placeholder, a 240 px chart).

## 9. Fixes implemented

| Fix | Files | Verified by |
|---|---|---|
| Wrap the palette in cmdk's `<Command>`; fresh state on each open | `command-palette.tsx` | `navigation.spec.ts` › palette; both reproduction paths give 0 errors |
| Root error boundaries: `app/error.tsx` (console layout) and `app/global-error.tsx` (root layout) | new files | A8, with the bug put back on purpose; A9 not triggered |
| Word-start filter: each typed word must start a word in the label (score 1) or a keyword (0.6), else appear inside a word (0.3) | `lib/command-filter.ts`, 6 unit tests | `command-filter.test.ts`; palette e2e checks "Dark theme" is first |
| A flat list while searching, so ranks aren't held by group order | `command-palette.tsx` | Same |
| Return focus on close to what had it, else to `#main` | `components/ui/command.tsx` | Palette e2e: focus back on Search after Escape |
| Palette search box 44 px on touch; unchanged at 32 px with a mouse | `components/ui/command.tsx` | Phone: box 342×44, items 44. Desktop: box 368×32, items 32 |
| Scrolling tables become a focusable, named region only when they actually scroll | `lib/use-scrollable.ts`, `components/ui/table.tsx`, `chart-card.tsx`; outer wrappers changed to `overflow-hidden` | axe clean on all pages with table views on |
| A `<title>` in the 404 page | `not-found.tsx` | `navigation.spec.ts` › 404 |
| Coarse-pointer 44 px rule extended to every trigger slot; the header logo link is 44 px | `globals.css`, `site-header.tsx` | `mobile.spec.ts`, widened to every page |
| `ResizeObserver` stub for jsdom | `test/setup.ts` | Vitest 63/63 |
| Tests: palette test rewritten end to end; 404 test checks the title after going back; touch test covers every page; Stop locator exact | `e2e/*.spec.ts` | e2e-run5 |

**No assertion was weakened.** The touch test now covers every page instead of one. The palette test went from "opens" to the full journey. The 404 test checks one more thing.

**The P1 remediation's fixes** are in §16: one row per finding, with the files, the regression test and the before and after numbers.

## 10. Screenshots and evidence

Kept with the local test logs (not committed):

| File | Shows |
|---|---|
| `ctrl-k-after.png` | **Before:** the palette crash replaced the console with the framework's error page |
| `palette-1280-dark-search.png` | **After:** the palette on desktop, "dark" typed, "Dark theme" first |
| `palette-390.png` | **After:** the palette on a phone, 44 px rows |
| `not-found-1280-dark.png` | The 404 page inside the console, title "Page not found · FailoverLM" |
| Per-page screenshots at 390 and 1280, light and dark | Taken for the role reviews, before these fixes |

**Logs:**
- `e2e-run2.txt` to `e2e-run5.txt`;
- the Vitest, typecheck and build logs;
- sweep-2 (JSON);
- history-check (JSON);
- sec-check (the 9 API responses scanned).

**Added for §16:**
- `p1-before`, `p1-before-b` and `p1-after` (JSON): the P1 measurements on 5d1c344 and on the fixed console;
- `csp-dev` and `csp-prod` (JSON): 22 loads each, with every CSP report;
- the Playwright logs of every run in §16.9, with the traces of any failure;
- `ci-build`, `ci-e2e`, `sweep-final` and `history-final`: the run against the production build.

## 11. Browser console and network findings

**Now, on the production build (`sweep-final`, `history-final`):**
- **Sweep:** 30 page loads (10 pages × 390 light touch, 768 dark touch, 1280 light), 1,275 requests. 0 responses ≥ 400, 0 failed requests, 0 console errors, 0 page errors, 0 sideways scroll. 7 polls were cancelled by moving to the next page (expected). At 1280, every chart's table view was switched on (16 tables over 10 pages) and axe found 0 violations.
- **Back, forward and refresh:** Back and Forward between pages, a reload keeping the request-log filter and page, Back from a filtered log (it leaves the page, by design), and Back from a 404 all behave as expected (6 of 6). The only console line was the browser's own 404 status for the missing page. Production shows no React error there; BUG-10 is development-only.
- **CSP:** 0 violations over 22 loads and 4 flows, in development and in production (§16.4).

**At 5d1c344, on `next dev`:**
- **Sweep:** 30 page loads (10 pages × 3 viewports), 1,299 requests.
  - 0 responses ≥ 400;
  - 0 failed requests;
  - 0 console errors, 0 page errors.
  - 85 requests were cancelled because the script moved to the next page while a poll was in flight. That's expected.
- **Back, forward and refresh:**
  - no errors except on the 404 page;
  - there, the browser logs the 404 status, which is expected;
  - in development only, React logs BUG-10.
- **Production build** (`next start` on 51304), same 404 steps: only the browser's 404 status line.
- **Design note, not a bug:** the request log's filters and paging replace the history entry (`history: "replace"`), and so does the range picker. A refresh or a shared link keeps the filters, but Back leaves the page instead of stepping back through filter states. Whether Back should step through filters is a product decision.

## 12. Security findings

- **Pass:**
  - loopback-only binding;
  - cross-site POSTs refused;
  - bad bodies and unknown views refused;
  - no secret-shaped strings in any API response;
  - shell-safe command building;
  - security headers present;
  - **a nonce-based Content-Security-Policy** on every page, with no `'unsafe-inline'` or `'unsafe-eval'` for scripts in production (§16.4).
- **Open:**
  - **no console sign-in.** By design while the console is loopback-only (ADR 0009, Proposed), but it has to exist before the console is reachable from anywhere else.
- **Not tested:**
  - keys switched on (401, 403, 429), and the playground's key path;
  - cross-tenant isolation as seen through the console.

  The gateway's own suite covers its auth and tenant rules (653 tests on `main`). That's v1 evidence, not console evidence.
- **No destructive testing was done.** Nothing ran against anything but the local stack.

## 13. Responsive testing results

Re-run on the production build for §16 (`sweep-final`, Playwright's phone project).

| Viewport | Result |
|---|---|
| 360×780 touch | No page scrolls sideways; navigation sheet opens; every visible control is ≥ 44 × 44 px on every page |
| 390 touch, light | 10 pages: no sideways scroll, no errors. The palette's search box is 342 × 44 px, and focus returns to Search after Escape |
| 768 touch, dark | 10 pages: no sideways scroll, no errors |
| 1280 light and dark | 10 pages: no errors, no sideways scroll. axe clean with every chart table on, and in light and dark in Chromium, Firefox and WebKit (`pages.spec.ts`). The request log fits (P1-6: 0 px hidden) |

**Fixed in the P1 pass (§16):** the playground's hand-over on phones and tablets (H6); layout shift (B6), now under 0.1 on every page at 390 and 1280; the request log at 1280 (E5).

**Still open, from the reviews:**
- at 768 the sidebar leaves 512 px for content (P2);
- some text truncates at 320 px (P2).

## 14. Remaining issues and backend dependencies

**P1 findings from the role reviews: all 13 fixed and verified (§16).** 13 distinct; the toggle contrast is in two reviews.

| # | Finding | Review |
|---|---|---|
| 1 | "Failovers" and "From a fallback" contradict each other on Overview and Routing | UX |
| 2 | "Revoke…" on fixture key rows looks functional | UX |
| 3 | The Budgets rate-limit panel points at fixture numbers | UX |
| 4 | Selected toggle items nearly invisible (1.06–1.16:1) | Visual, accessibility |
| 5 | Empty-state text sits on the backdrop's track lines and looks struck through | Visual |
| 6 | The request log is cut off at 1280 | Visual |
| 7 | The playground's hand-over is off-screen on phones and tablets | Visual |
| 8 | Focus is lost when the mobile navigation sheet closes (2.4.3) | Accessibility |
| 9 | ECharts overwrites every chart's accessible name (1.1.1) | Accessibility |
| 10 | Focus outlines are 50% alpha, about 1.9:1 in light (1.4.11, 2.4.7) | Accessibility |
| 11 | The "streaming" badge text is 3.76:1 (1.4.3) | Accessibility |
| 12 | Endless background animations with no in-page pause (2.2.2) | Accessibility |
| 13 | Layout shift up to 0.56 while data loads | Performance |

**Lower-priority findings, still open** (not re-reviewed since the P1 pass):
- UX: 16 P2 and 6 P3.
- Visual: 12 P2 and 9 P3.
- Accessibility and performance: 10 P2 and 5 P3. Touch targets, the eleventh P2, is fixed.

The project's front-end standard says findings are fixed before merge.

**Backend dependencies** (gateway endpoints, each needing an operator credential first):

| Gap | Needed endpoint |
|---|---|
| `request-log` | `GET /v1/admin/attempts` |
| `key-admin` | `GET/POST /v1/admin/keys`, revoke |
| `budget-balance` | `GET /v1/admin/budgets` |
| `breaker-state` | `GET /v1/admin/targets` |
| `models-endpoint` | `GET /v1/models` |
| `console-login` | An operator identity |

`settings-write` is not a gap: the console doesn't change config, by design.

**A proposal for the first three** (request log, key admin, budget balances) is in `docs/console/gateway-endpoints.md`: the data each would read, from which store, and who may call it. It is marked **Proposed**, and lists 12 decisions for the owner, among them how an operator is identified and whether a tenant key may read its own rows. No endpoint was added, and the gateway's behaviour is unchanged.

**Not yet tested:**
- real devices;
- LCP and INP;
- the root-layout error page;
- the console's CI job on GitHub.

Keys on, real outages, real budget exhaustion and a breaker trip were tested on 23 Dec (§17); Firefox and WebKit on 22 Dec (§16.8).

**Also open:**
- **The console isn't in CI.** v1's CI runs only the root checks.
- **Before any push**, commit 36cb54b needs its message and two comments reworded: they name local tool-instruction files. The current tree is clean.
- **BUG-10** (development only).

## 15. Overall readiness assessment

**Ready for local use as an operator view of the live parts.** Overview, Providers, Models, Routing, Usage, the Budgets caps and refusals, the key and revoke command builders, and the playground all work against the real v1.0.0 gateway. The numbers match Prometheus, the failover is real, and the browser shows no errors on any page, in Chromium, Firefox or WebKit, in development or in the production build.

**Not ready to merge or ship as v1.1:**
1. **58 P2 and P3 review findings are open**, and the front-end standard has them fixed before merge too. No P1 is open (§16).
2. **Three pages are capped by the backend.** The request log, the key list and budget balances can't be live until the gateway has operator endpoints. The proposal (`docs/console/gateway-endpoints.md`) has 12 decisions open.
3. **The paths most likely to fail in real use now pass** (23 Dec, §17): keys on, outages, budget exhaustion, a breaker trip. They were exercised once each, on loopback, with a fake provider.
4. **Browsers:** Chromium, plus Playwright's builds of Firefox and WebKit. No real browser on a real device, and only emulated sizes.
5. **CI:** the console's job is written and its steps pass on this machine, but it has never run on GitHub.
6. **36cb54b** has to be reworded before the branch leaves this machine.

**Evidence level: Project.** One machine, loopback, synthetic traffic and a fake provider. None of it is production evidence.

## 16. P1 remediation: before and after

**Date:** 22 Dec 2026, evening, after the report above. All 13 P1 findings in §14 were reproduced, fixed and measured again. Each one has a regression test that fails on the old behaviour and passes now.

- **Before:** a scripted Chromium measurement of the console at 5d1c344, taken before any change (`p1-before`, `p1-before-b`).
- **After:** the same script on the fixed console (`p1-after`), plus the new tests in `e2e/review-fixes.spec.ts` (18 tests) and three new Vitest files.
- Both were run against the same local stack, with real traffic in Prometheus.

### 16.1 Tracker

| # | Finding | Before | After | Regression test | Status |
|---|---|---|---|---|---|
| 1 | Failover and fallback labels contradict each other | "Failovers" beside "From a fallback", on Overview and Routing | "Mid-answer failovers" and "Fallbacks", each with a one-line definition (shown on hover, read by screen readers) | `review-fixes` › P1-1 | **FIXED** |
| 2 | "Revoke…" on fixture key rows looks functional | 3 Revoke buttons on fixture rows | 0. The actions column appears only when the rows come from the gateway. The revoke builder takes a typed prefix | `keys-view.test.tsx` (2); `keys.spec.ts` › fixture rows offer no Revoke | **FIXED** |
| 3 | The rate-limit panel points at fixture numbers | Sends the reader to the fixture key list | Says where limits come from and that no endpoint lists keys yet; gives v1.0.0's own command, `npm run keys -- list`, with a copy button | `review-fixes` › P1-3 | **FIXED** |
| 4 | Selected toggle items nearly invisible | Pressed vs unpressed: 1.06–1.16:1 | 17.69:1 light, 15.18:1 dark (range picker, chart/table switch, theme) | `review-fixes` › P1-4, light and dark | **FIXED** |
| 5 | Empty-state text on the backdrop's track lines | Text drawn over the tracks (Budgets, Playground) | On an opaque chip in the card colour; text at least 4.5:1 | `review-fixes` › P1-5, light and dark | **FIXED** |
| 6 | Request log cut off at 1280 | 80 px of the table past the edge | 0 px | `review-fixes` › P1-6 | **FIXED** |
| 7 | Playground hand-over off-screen on phones and tablets | Top of the answer at 1,035 px (390 wide) and 1,036 px (768) on a 900 px screen | 633 px and 661 px: on screen | `review-fixes` › P1-7 | **FIXED** |
| 8 | Focus lost when the mobile navigation sheet closes | Focus on the page body after Escape, and after a link | Escape → the menu button; a link → the new page's main content | `review-fixes` › P1-8 | **FIXED** |
| 9 | ECharts overwrites every chart's accessible name | 4 of 4 names generated by the library, e.g. "This is a chart… 1797936540000, 0, …" | 0 of 4. Each name is written from the data, e.g. "Requests a minute by SLI class: line chart, 2 lines. Latest: excluded 0.0/min; good 0.0/min. Peak: excluded 2.7/min. The table view lists every value." | `review-fixes` › P1-9; `describe.test.ts` (6) | **FIXED** |
| 10 | Focus outlines at 50% alpha | Browser "auto" style, 1 px, alpha 0.5: 1.91:1 light, 2.67:1 dark | Solid, 2 px, full strength: 3.82:1 light, 7.03:1 dark | `review-fixes` › P1-10, light and dark | **FIXED** |
| 11 | The "streaming" badge text | 3.76:1 light | 5.71:1 light, 9.37:1 dark | `review-fixes` › P1-11, light and dark | **FIXED** |
| 12 | Endless background animations with no pause | 15 endless animations running; no control | A Motion setting. With "Reduce motion" on: 0 endless animations running, and the choice holds after a reload | `review-fixes` › P1-12 | **FIXED** |
| 13 | Layout shift while data loads | Worst 0.428 (API keys, 390 px); Overview 0.174 at 1280. The review's own figure: 0.56 on Overview at 390 | Worst 0.044 (Settings, 390 px). Every page is under 0.1 at 390 and at 1280 | `review-fixes` › P1-13 at 1280 and 390 | **FIXED** |

**13 of 13 fixed and verified. 0 open.** Layout shift per page, before → after (Chromium, development server):

| Page | 390 px | 1280 px |
|---|---|---|
| Overview | 0.170 → 0 | 0.174 → 0 |
| Providers | 0.058 → 0 | 0.051 → 0 |
| Models | 0.081 → 0 | 0.024 → 0 |
| Routing | 0.289 → 0 | 0.144 → 0.005 |
| Request log | 0.109 → 0 | 0.067 → 0 |
| Usage | 0.039 → 0 | 0.001 → 0.011 |
| Budgets | 0.131 → 0 | 0.009 → 0 |
| API keys | 0.428 → 0.019 | 0.169 → 0 |
| Playground | 0.134 → 0 | 0.007 → 0 |
| Settings | 0.105 → 0.044 | 0.038 → 0.017 |

The 390 px figures use a 390 px touch window without Chromium's mobile emulation, because with mobile emulation on, Chromium reported no layout shifts at all, even where the page visibly jumped.

**Measured again on the production build of the final code** (§16.9): all 13 hold with the same numbers. Layout shift differs only in the third decimal: Usage 0.011 → 0 and Settings 0.017 → 0 at 1280, Usage 0 → 0.001 at 390. The worst is still Settings at 390 px, 0.044.

### 16.2 Each finding: where, impact, cause, fix

1. **Failover and fallback labels.**
   - **Where:** Overview's tiles and failover chart; Routing's facts and charts.
   - **Impact:** "Failovers 9" next to "From a fallback 0" leaves an operator unsure whether the gateway failed over at all.
   - **Cause:** the two tiles show two different gateway counters under names that read as the same event. `failoverlm_failovers_total` counts answers that broke after they started and were carried on by another target. `failoverlm_fallbacks_total` counts requests whose first target couldn't answer, so a later one answered from the start.
   - **Fix:** names that say which is which, with a definition beside each, from one shared source (`lib/counters.ts`).
2. **Revoke on fixture rows.**
   - **Where:** the API keys table.
   - **Impact:** a fixture row's Revoke built a real-looking command for a key that doesn't exist. Someone could run it and think a key was revoked.
   - **Cause:** the actions column didn't check where its rows came from.
   - **Fix:** no actions column while the rows are fixtures. The revoke builder stays, with a typed prefix. When the gateway can list keys, the row action comes back.
3. **Rate-limit panel.**
   - **Where:** Budgets › Rate limits.
   - **Impact:** it sent the reader to synthetic rows as if they were the real limits.
   - **Fix:** the panel says each tenant key can carry its own limit (set with `--rate` when the key is made), that a request over it gets a 429 with `Retry-After`, and that the gateway has no endpoint to list keys yet. It then gives the command that does list them, `npm run keys -- list`: v1.0.0's own key tool, which prints each key's rate.
4. **Selected toggles.**
   - **Where:** every toggle group: range picker, chart/table switch, theme and motion in Settings.
   - **Impact:** you couldn't see which option was chosen (WCAG 1.4.11).
   - **Cause:** the pressed state was a light grey on a near-identical grey.
   - **Fix:** the pressed item is drawn in the text colour with the background colour for its text, and unpressed items get a border.
5. **Empty-state text.**
   - **Where:** empty charts on every chart page.
   - **Impact:** the text looked struck through.
   - **Cause:** it was drawn straight over the backdrop's track lines.
   - **Fix:** one empty-state component for every chart. The tracks stay, and the text sits on an opaque chip.
6. **Request log at 1280.**
   - **Where:** the Request log table.
   - **Impact:** Cost and Took, the columns an operator scans, were off the right edge on a laptop screen.
   - **Cause:** the table was used from 640 px up, but its eight columns don't fit beside the sidebar until well past 1,280.
   - **Fix:** the table is used from 1,280 px, with Tenant·feature from 1,536 px. Below 1,280 the log is a list of cards. Numbers are right-aligned.
7. **Playground on phones and tablets.**
   - **Impact:** the failover, the thing the page exists to show, happened below the fold.
   - **Cause:** the break controls sat between the request and the answer in reading order.
   - **Fix:** one grid in reading order: request, answer, then the break controls. Desktop keeps two columns. Send scrolls the answer into view (at once, not smoothly, when motion is reduced).
8. **Mobile navigation focus.**
   - **Impact:** keyboard and screen-reader users lost their place after closing the menu (WCAG 2.4.3).
   - **Cause:** Radix returns focus to a sheet's own trigger, but this sheet is opened by a separate button, and following a link removes the link that had focus.
   - **Fix:** after Escape, focus returns to the menu button. After a link, it goes to the new page's main content, without scrolling. The sheet's screen-reader title and description now say what it is ("Navigation") instead of the UI kit's placeholder text.
9. **Chart names.**
   - **Impact:** screen readers read out raw millisecond timestamps (WCAG 1.1.1).
   - **Cause:** ECharts' aria component replaces the chart container's `aria-label` with its own generated text.
   - **Fix:** the component is removed, and aria is switched off in each chart. Each chart's name is a short summary written from its data: the number of lines or bars, the latest values, the peak, and a pointer to the table view, which lists every value.
10. **Focus outlines.**
    - **Impact:** keyboard users couldn't see where they were (WCAG 2.4.7, 1.4.11).
    - **Cause:** the focus colour was used at 50% alpha, with the browser's thin "auto" outline.
    - **Fix:** full-strength colour, and a solid 2 px outline 2 px from the element, across the page and the 11 UI components that draw focus rings.
11. **Streaming badge.**
    - **Impact:** low-vision users can't read the answer's state (WCAG 1.4.3).
    - **Fix:** the badge uses the primary colour for its text and border, on the card.
12. **Motion.**
    - **Impact:** WCAG 2.2.2 asks for a way to stop motion that runs longer than 5 seconds. The console honoured only the operating system's setting.
    - **Fix:** a Motion setting, reachable in three places: the theme menu in the header ("Reduce motion"), the command palette, and Settings › Appearance. When on:
      - every CSS animation and transition on the page is cut to a single near-instant run, and the moving backdrop is hidden;
      - the animation library is told to reduce motion, and charts stop animating;
      - the choice is kept in a cookie that the server reads, so the first paint after a reload is already still.

      The default follows the operating system's setting.
13. **Layout shift.**
    - **Impact:** content jumped as data arrived, causing mis-clicks and lost reading place.
    - **Cause:**
      - loading placeholders far smaller than the content (Overview at 390: 312 px of placeholder for 1,957 px of content);
      - whole sections that appeared only after the first fetch.
    - **Fix:**
      - each section draws its real frame at once, with placeholders the size of what replaces them (charts at their drawn height, tiles at their value's height);
      - the config, the key list and the request log are fetched on the server, so they are in the first HTML.

### 16.3 A test whose requirement changed

`keys.spec.ts` › "revoke from the table" filled the revoke form from a fixture row's Revoke button. P1-2 removes that button, so the test now checks that fixture rows offer no Revoke, and that a typed prefix builds the same command. **The command assertions are unchanged.** The path from a row to the form is still tested, in `keys-view.test.tsx`, with rows marked as coming from the gateway. This is a change in what the product should do, not a weaker test.

No other assertion was changed or removed.

### 16.4 Content-Security-Policy

- **How it's set:** per request, in `proxy.ts`, with a fresh 128-bit nonce (`lib/csp.ts`). Next.js puts the nonce on its own scripts, and the root layout passes it to next-themes for its inline theme script.
- **Production policy:** `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.
- **Decisions:**
  - **No `'unsafe-inline'` for scripts,** and no `'unsafe-eval'` in a production build.
  - **Styles allow `'unsafe-inline'`, on purpose.** The console sets style attributes (chart heights, the backdrop, toasts), which a nonce can't cover. An injected style can't run code.
  - **No `upgrade-insecure-requests`:** the console serves plain http on loopback (the `console-login` gap).
  - **Development only:** `'unsafe-eval'` (React's error overlays) and `ws:` (hot reload).
- **What the policy found:** zod 4 probes for compiled parsers with `Function("")` on first use. A strict policy refuses that, and the browser reported a violation on every page of the production build. `z.config({ jitless: true })` turns the probe off; validation is unchanged.
- **Verified,** in the development server and in the production build, 22 page loads each (10 pages and the 404 page, light and dark):
  - the policy header on every page;
  - 0 violations;
  - 26 of 26 charts drawn;
  - fonts loaded and the theme applied.

  Four flows also ran with 0 violations: the palette, switching to dark from the palette, a toast, and a playground answer. Regression tests: `review-fixes` › CSP; `csp.test.ts` (5).

### 16.5 BUG-10: root cause found

On the not-found path, React draws next-themes' inline theme script in the browser instead of taking it over from the server HTML. React never runs a script it creates in the browser, and in development it warns about it.
- The theme is still right, because the server HTML's own script, which carries the nonce, already ran.
- The production build logs nothing for it, and the policy reports no violation, because the browser-made copy never runs.
- Fixing it means replacing next-themes' script with the console's own. Recorded as **P3, development only, open**.

### 16.6 Found during this pass, and fixed before the commit

- **Hydration error:** a placeholder `<div>` inside a stat tile's `<p>` gave a hydration error on Overview, Usage and Budgets. The browser console check caught it; it's a `<span>` now.
- **Test stubs:** two new test stubs (`scrollIntoView`, `matchMedia`) assumed a DOM, and broke the 5 Vitest files that run in Node. The full Vitest run caught it; the stubs are now guarded.
- **BUG-12, WebKit hydration:** timestamps now use one fixed pattern built from `formatToParts` (`timestamp()`, with a unit test that holds in any time zone), and key ages are measured from the time the list was read (`fetchedAt`), so server and browser agree.
- **BUG-13, Safari focus:** the Search button takes focus before it opens the palette, so closing the palette returns focus to it in every browser.
- **BUG-14, empty windows:** every empty state takes the height of the chart it stands in for and of that chart's loading placeholder. Budgets' compact refusal charts draw at 128 px in all three states. A new component test (`plot-heights.test.tsx`) renders each chart page loading and then with an empty window, and compares every chart slot's height. It fails on the old code.
- **TD-5, typing before hydration:** the server-rendered forms (API keys, playground) can be typed into before React takes the page over, and the form doesn't see that first value until the next keystroke. For a person this only matters on a slow first load in development. The two tests now wait for the page to settle, like the palette test.
- **TD-6, clipboard in other engines:** Chromium's assertion is unchanged (it reads the clipboard back). In Firefox and WebKit, which Playwright can't grant clipboard access, the test records what the page writes.
- **Documentation:** `integration-gaps.md` said every attempt is a ledger row. The ledger holds answered attempts and first-token timeouts only. Corrected, together with the request-log gap's text in the console.

### 16.7 The console in CI

`.github/workflows/ci.yml` has a second job, `console`, beside v1's `check`. It changes nothing in `check`.

1. Valkey and Postgres as service containers, the same versions as `check`.
2. `npm ci` at the root (the local test stack runs the gateway from `src/`) and in `web/`.
3. `web/`: typecheck, lint, Vitest, production build.
4. Playwright's Chromium, with its system libraries.
5. Prometheus and an OTLP receiver: `docker-compose.yml`'s `observability` service.
6. The local test stack, with both stores and telemetry on.
7. A few requests through the gateway, then a wait until Prometheus has `failoverlm_requests_total`. The chart tests need data, and the job fails here rather than letting them pass on an empty window.
8. `npx playwright test`, desktop and phone, against the **production build** (`CI` set: `npm run start` instead of `next dev`), so the strict production policy is what gets tested.
9. The HTML report, the traces and the stack's log are uploaded as an artifact, whether the run passed or failed.

**Status: written, not yet run on GitHub.** It runs on the first push or pull request. The same steps were run on this machine (§16.9), with the local ports in place of CI's.

### 16.8 Firefox, WebKit and stability

**How they run.** `E2E_ENGINES=firefox,webkit` adds two projects: Playwright's own builds of Gecko and WebKit, at 1280 × 900. They run every spec except the phone spec, which stays on Chromium. Without the variable the suite is Chromium only, as in CI. These are browser engines on this machine, not Firefox or Safari on real devices. `retries` is 0 in every project, so a failure is never hidden by a second attempt.

**First run (18:04): 87 of 96.** All nine failures were real, in the product or in the test harness. None was fixed by loosening an assertion:

| Failures | Engine | Cause | Fix |
|---|---|---|---|
| 6: Request logs, API keys and Settings, light and dark (`pages.spec`: no console errors) | WebKit | BUG-12: hydration mismatch. WebKit writes dates with " at "; key ages were measured from two clocks | `timestamp()` from `formatToParts`; ages from `fetchedAt` |
| 1: the command palette (`navigation.spec`: focus returns to Search) | WebKit | BUG-13: Safari doesn't focus a clicked button | The Search button takes focus before it opens the palette |
| 2: the key builder's Copy (`keys.spec`) | Firefox, WebKit | TD-6: Playwright grants clipboard permissions only in Chromium | The test records what the page writes; Chromium's check is unchanged |

Re-running the key-builder test in WebKit then showed TD-5 (typing before hydration), fixed by waiting for the page to settle.

**After the fixes** (times are when each run ended):

| Run | Projects | Result |
|---|---|---|
| 18:20, development server | all four, 146 tests | **145 of 146.** WebKit's key builder: the Copy click timed out (below) |
| 18:26, development server | Firefox and WebKit, 96 tests | 96 of 96 |
| 18:28, development server | WebKit, the two key tests × 20 | 40 of 40 |
| 18:39, development server, after the last code change | all four, 146 tests | **146 of 146** (6.6 min) |
| 18:45, development server | all four, 146 tests | **146 of 146** (6.3 min) |
| Production build, `CI=1` (§16.9) | all four, 146 tests | **146 of 146** (5.5 min); HTML report written |

**The one intermittent failure.** In the 18:20 run, WebKit's key-builder test timed out clicking Copy.
- **What happened:** for the whole 60 s, Playwright found the button visible, enabled and stable, scrolled it into view, and about 114 hit tests at its centre all landed on `<html>`. So the state was stuck, not a moment's race.
- **Ruled out:**
  - a modal layer: the test opens no dialog, menu or select, so nothing sets `pointer-events: none` on the body, and nothing else in the console sets pointer events on the body or the page;
  - smooth scrolling: the CSS only ever sets `scroll-behavior: auto`;
  - an overlay: the toast region or the development overlay would be named as the element in the way, not `<html>`;
  - typing before hydration: the wait for the page to settle was already in that run;
  - text drawn from the browser's clock on this page: there is none. Key ages use `fetchedAt`.
- **Not seen again:** the test passed in every WebKit run after it: 18:26, 20 times in a row at 18:28, and the full runs at 18:39, 18:45 and 18:51 (production build). That is 1 failure in 25 logged WebKit runs of the test; three quick runs on its own, not logged, passed too. Firefox and Chromium never failed it.
- **Root cause: not determined.** That run's trace wasn't kept, because Playwright clears its results folder at the start of every run. Every later run's failure traces are copied aside. The test is unchanged: no retry, no longer timeout, no skip. If it comes back, its trace is the next step.

### 16.9 The CI job's steps on this machine

The `console` job's steps, run in order against the production build (18:46–18:55). Local ports stand in for CI's (Prometheus on 51321, not 9095); the local test stack was already running with both stores and telemetry on.

| Step | Result |
|---|---|
| `npm run build` | Compiled, TypeScript clean, 21 routes plus the proxy |
| Three requests through the gateway, then wait for `failoverlm_requests_total` in Prometheus | 3 of 3 answered; `failoverlm_requests_total` appeared in Prometheus |
| `npm run start` (production server, fixtures on) | Answered 200. The CSP header carries a per-request nonce and `'strict-dynamic'`, with no `'unsafe-inline'` or `'unsafe-eval'` for scripts |
| `CI=1 npx playwright test`, all four projects | **146 of 146** (5.5 min); HTML report written |
| The HTML report for the artifact | Written to `web/playwright-report/` (ignored by git) |
| Browser sweep, then back, forward and refresh (§11, §13) | 0 problems in 30 loads and 1,275 requests; 0 axe violations with 16 chart tables on; history 6 of 6, with only the browser's 404 status line |
| The P1 measurements again, on the final code | 13 of 13 still fixed, with the same numbers as the first measurement (QA report §16.1): toggles 17.69:1 light and 15.18:1 dark, focus outlines 3.82:1 and 7.03:1, 0 Revoke buttons on fixture rows, the playground answer at 633 and 661 px. Layout shift at most 0.044 (Settings, 390 px); at 1280 only Routing shifts, by 0.005 |

Also on the final code: Vitest 16 files, **82 of 82**, 0 skipped; `web` typecheck and lint 0 errors / 0 problems; the repository root's `npm run check` with the stores required: typecheck 0, lint 0, **653 of 653** tests, 0 skipped (18:46).

## 17. Real-backend tests

**Date:** 23 Dec 2026, 11:40–12:10 IST, on the P1 commit (bf76687) plus the fixes below. These are the four areas §14 listed as never exercised. Each was run against the local test stack on loopback: the v1.0.0 gateway with both stores and telemetry on, the fake provider, Valkey, Postgres and Prometheus. The console is the development server on 51300, or the production build on 51304 for the Prometheus outages. The gateway's code was not changed.

Log names refer to local test logs (not committed).

### 17.1 A breaker trip (C4, D5)

- **How:** the fake provider was scripted to reset the connection on its next 12 answers from `primary`. Then 12 requests were sent at once, and 4 more after them, all on `relay`.
- **Gateway:** all 16 answered 200, from `backup`. The breaker logged `closed → open` at 11:44:31 IST, after the 12th failure inside its 30 s window (minimum 10 calls, half failing). The 4 later requests skipped `primary` (`skipped_circuit_open`). Prometheus: `failoverlm_breaker_transitions_total{from="closed",to="open"}` 1.
- **Console, Providers, 1h:**
  - Attempts 28, Answered 57.1%, Skipped 4;
  - Attempts by result: backup · ok 16, primary · upstream_connection_lost 12, primary · skipped_circuit_open 4;
  - Circuit breaker changes: fake · primary · closed → open 1.
- **Recovery:** after the 30 s cool-down, the next request went to `primary` and answered. The gateway logged `half_open → closed` at 11:45:27, and Providers showed both rows. The move from open to half-open isn't logged or counted by the gateway, so the console can't show it. The live state needs `breaker-state` (§14).
- **Evidence:** `breaker-codes`, `breaker-times`; screenshots `breaker-providers`, `breaker-recovered-providers`.

### 17.2 Budget exhaustion (F4)

- **How:** tenant `demo`, feature `summarise` (cap $0.005 a day), keys off. 48 requests at once, then one at a time until three 402s came in a row.
- **Gateway:** at once, 46 answered and 2 got 402. One at a time, the 21 after them answered, then 402 three times. Another feature of `demo` still answered, and `default` was untouched. The 402 body says which cap, when it resets, and that each target was skipped.
- **The budget holds the worst case.** A request reserves its largest possible cost (max tokens × price) before any model is called. So "used up" depends on the request: at the same moment, 512 max tokens got 402 while 256 and 16 answered. The playground's first try (256 max tokens) answered for this reason. It got its 402 after 60 one-token requests had drained what was left.
- **Counts:** gateway 402s 5; Prometheus `failoverlm_requests_total{outcome="budget_exhausted"}` 5 and `failoverlm_budget_denials_total` 15.
- **BUG-15, found and fixed:** Budgets showed "Requests refused 15". The tile read the denial counter, which counts attempts: a refused request skips each of its route's three targets, so one refusal is three denials. The tile now reads refused requests (5) and puts the skipped attempts in its hint ("5 · over a cap, last 1h · 15 attempts skipped"). The two charts keep the denial counter, and their titles now say "attempts skipped". Tests: `prometheus.test.ts` (the query) and the new `budgets-view.test.tsx` (the tile). Both fail on the old code.
- **Playground:** with tenant `demo` and feature `summarise`, HTTP 402, shown in the status line and the alert. Its words are BUG-16 (§17.3).
- **Evidence:** `budget-codes`, `budget-402`; screenshots `budget-*`, `pg-402-*`.

### 17.3 Keys switched on (G6, H7, S8)

- **How:** the stack restarted with keys required. Five test keys were made with the key CLI in the test Postgres: `demo` at 60 a minute, `default` at 60, `default` at 1 a minute, `default` limited to `relay-instruction`, and one revoked straight away. Each key was written only to a private file and never printed. All five were revoked at the end.
- **12 cases through the playground's form, in Chromium:**

  | Case | HTTP | Result |
  |---|---|---|
  | No key | 401 | Refused, explained |
  | Malformed key | — | The form refuses it; nothing is sent |
  | Unknown well-formed key | 401 | Refused, explained |
  | Valid key | 200 | Answer complete |
  | Key limited to `relay-instruction`, on `relay` | 403 | Refused, explained |
  | The same key on `relay-instruction` | 200 | Answer complete |
  | Rate-1 key, first send | 200 | Answer complete |
  | Rate-1 key, second send | 429 | Refused, with the wait (55 s) |
  | Revoked key | 401 | Refused, explained |
  | `demo` key, feature `summarise` | 402 | Refused, explained |
  | `demo` key, another feature | 200 | Answer complete |
  | `default` key with Tenant set to `demo` | 403 | Refused, explained |

  The unknown-tenant 403 was run with keys off ("nobody": refused, explained).
- **BUG-16, the words, found and fixed.** The gateway sends a machine code with each refusal. The playground now words each code itself and falls back to the gateway's own message for a code it doesn't know:

  | Code | Before | Now |
  |---|---|---|
  | `missing_api_key` | The gateway wants a tenant key (send a tenant key: Authorization: Bearer flm_live_…). Add one under Key. | This gateway asks for a tenant key. Paste one into Key, under More options. |
  | `invalid_api_key` | The gateway wants a tenant key (invalid, revoked or expired API key). Add one under Key. | The gateway didn't accept this key: it's wrong, revoked or expired. Check Key, or make a new one with npm run keys -- create. |
  | `budget_exhausted` | Over budget: the budget for feature demo/summarise is used up; it resets at 2026-12-24T00:00:00.000Z: fake/primary skipped (over budget); fake/backup skipped (over budget); fake/last-resort skipped (over budget). Budgets reset at midnight UTC. | Over budget: feature demo/summarise has used its daily cap. It resets 24 Dec, 05:30. A smaller Max tokens may still fit: each request holds its largest possible cost. |
  | `rate_limited` | Too many requests: this key may send 1 requests a minute. Try again in 55 s. | Too many requests: this key may send 1 request a minute. Try again in 55 s. |
  | `tenant_mismatch` | Not allowed: this key belongs to tenant "default"; x-failoverlm-tenant can't change that | Not allowed: this key belongs to tenant default, and Tenant can't change that. Clear Tenant, or use a key made for that tenant. |
  | `route_not_allowed` | Not allowed: this key may not use route "relay" | Not allowed: this key can't use route relay. Pick a route the key allows, or use another key. |
  | `unknown_tenant` | Not allowed: tenant "nobody" has no budget configured | Not allowed: tenant nobody has no budget in the gateway's config. Use a tenant listed on Budgets. |

  The form's own message for a malformed key is now "That isn't a whole key: a key is flm_live_ and 43 more characters". Tests: six new cases in `playground.test.ts`, using the gateway's messages from this run.
- **For the gateway (not changed here):** its 429 message says "1 requests a minute" (`src/api/server.ts`). The console no longer shows that sentence as it is.
- **S8, no leaks:**
  - a key can't pay as another tenant (403 `tenant_mismatch`);
  - `demo`'s spent cap refused only `demo`;
  - none of the five keys appears in any log or state file: 0 of 179, covering the console's and the stack's logs, the stack's files and every result file of this run;
  - the console writes no key to browser storage (no storage calls in its code), and the Key field is a password input.
- **Evidence:** `keyson`, `keyson2` (results and a screenshot per case).

### 17.4 Outages (B7)

**The gateway down** (the stack stopped, Prometheus and the config still there):
- All 10 pages load in under 2 s (1.6–1.9 s to network idle), with 0 console errors, 0 page errors and 0 failed requests.
- Overview, Settings and the sidebar say the gateway is unreachable: "connection refused (is it running?)". The charts keep Prometheus's last hour. The playground shows its "isn't answering" banner with how to start it.
- **BUG-17, found and fixed:** a send said "No model could answer: the gateway is connection refused (is it running?)". No model was tried, and the sentence doesn't read. The console's route now gives this failure its own code (`gateway_unreachable`), and the playground says "The console couldn't reach the gateway: connection refused (is it running?). Send again once it's up." Tests: `api-routes.test.ts` (the code) and `playground.test.ts` (the words).

**Prometheus down**, on a second console (production build, 51304) pointed at a closed port and then at a port that accepts connections and never answers. The real Prometheus kept running for everything else.
- **Refused:** every page loads in about 1.5 s with 0 errors. Config-backed parts render as normal (routes, providers, models, caps, prices). Each metric panel shows its error, "connection refused (is it running?)", with Try again. Settings says Prometheus is unreachable.
- **Never answering:** each metric panel shows its loading skeleton, then "no answer in time" when the console's 8 s query limit ends (the API answered in 8.03 s). Settings' check gives up after 2 s. 0 errors.
- **BUG-18, found and fixed:** both cases were titled "Prometheus answered with an error", though Prometheus never answered. The title is now "No numbers from Prometheus" (other sources: "This source couldn't be read"), and the message under it says why. Test: `components.test.tsx`.
- **Design note, not changed:** a hung Prometheus costs each panel the full 8 s before its error. The panels could skip their queries while the readiness check is failing.
- **Evidence:** `gwdown`, `gwdown-pg2`, `promrefused`, `promhung` (page text, timings and a screenshot per page).

### 17.5 Checks after the fixes

On the final code of this change, with the stack back to keys off:
- Playwright, all four projects on the development server: **146 of 146** (6.3 min), 0 skipped, no retries.
- Vitest: 17 files, **90 of 90**, 0 skipped (82 before: the new tests are in `playground.test.ts`, `api-routes.test.ts`, `components.test.tsx`, `prometheus.test.ts` and the new `budgets-view.test.tsx`).
- `web` typecheck and lint: 0 errors, 0 problems. Production build: passes.
- The gateway's code (`src/`) is unchanged, so the root suite wasn't re-run (653 of 653 on 22 Dec).

## 18. P2 and P3 review findings

**Started:** 23 Dec 2026. The 58 lower-priority findings of the three UI role reviews (§14), fixed in batches. Each batch ends with the four-project Playwright run, Vitest, typecheck and lint, and is its own local commit. Each fix has a regression test in `e2e/review-p2.spec.ts` or a Vitest file, named by its finding (a11y-N, ux-N, visual-N: the number in that review). Each new browser test was run against the code before the fix, and failed there.

### 18.1 Tracker

| Review | Open at the start | Fixed | Still open |
|---|---|---|---|
| Accessibility and performance | 15 | 15 | 0 |
| UX | 22 | 22 | 0 |
| Visual | 21 | 21 | 0 |
| **Total** | **58** | **58** | **0** |

None still open. Next: the three reviews held again on the fixed console. BUG-23, found in batch 5, is open (bug table).

### 18.2 Batch 1: structure and accessibility

| Finding | Fix | Test |
|---|---|---|
| a11y-10 Landmarks and headings | The sidebar inset is a `div`, so the page has one `main` and the header is a banner. One `nav` ("Console") holds the home link and the page links; the sidebar's data-source card is a named region. Panel titles are `h2`, and `h3` inside a section with its own `h2`. The palette's hidden title is inside its dialog | axe structure rules on all 10 pages: one main, one banner, a named nav, headings in order |
| a11y-11 The nav toggle hides its state | `aria-expanded` and `aria-controls` on the menu button; its name is "Navigation" | Toggles, and names the nav |
| a11y-12 Field hints and errors not linked | The field kit links each hint and error to its control (`aria-describedby`); the prompt has `aria-keyshortcuts`; the break form's error is under its own field | Accessible descriptions in the browser; `fields.test.tsx` |
| a11y-13 Live regions on every keystroke (Keys) | No live region around the command; one status line that changes only when the command appears; errors after a field is left (`onTouched`); copy commands named on a `figure` | No `aria-live` in the form; the status line; the figure |
| a11y-14 Playground focus | Send is `aria-disabled` while streaming; focus moves to Stop and back; the shortcut doesn't start a second run | Keyboard run: focus on Stop, back on Send, one run |
| a11y-15 Mouse-only chart controls | Legends don't hide series; tooltips stay inside the chart; Escape closes a tooltip | A legend click leaves every series drawn |
| a11y-16 and ux-4 SLO pass or fail by colour only | The tile says "Meets" or "Below" the 99.5% SLO in this window, and that the SLO is judged over 30 days | Tile text; `fields.test.tsx` › sloHint |
| a11y-17 Cut off at 320 px | The phone list's target line wraps | At 320 px, not cut off |
| a11y-24 Reduced-motion gaps | Animation delays reset under reduced motion. The smooth scroll already checked the setting | — (CSS) |
| a11y-25 Smaller announcement and focus issues | "Sending to <route>…" announced; a failure announced once; no toast repeating the armed line; the break form's failure inline; loading is a status with words; the pager's ends keep focus; the failover marker's details are in the text; `scroll-padding-top` under the sticky header | Pager focus at the last page; loading status; `fields.test.tsx` › Pager |

**After batch 1:** Playwright, four projects, **179 of 179** (7.8 min; 146 before plus 11 new tests in three projects); Vitest **94 of 94** in 18 files; typecheck and lint clean.

### 18.3 Batch 2: words and content

| Finding | Fix | Test |
|---|---|---|
| ux-5 Raw machine values on charts and in the log | One map of short names (`lib/labels.ts`): "answered", "caller left", "stalled", "connection lost", "skipped (breaker)" and so on. Chart lines, bars and legends use it; each chart's table view keeps the raw value beside it, to match against the gateway's logs. The log's outcome reads "failed · connection lost" | `series.test.ts`, `wording.test.tsx` › labels |
| ux-6 Routing card mixes config and live numbers under one badge | The config's facts stay under "Config file"; the window's numbers sit in their own row, headed by the window ("The last hour") and a Live · Prometheus badge | The live row and its badge |
| ux-7 A by-design gap read as a promised feature | Gaps have a kind. Changing routes, budgets and limits says "done in the config file, on purpose" | The Budgets notice |
| ux-8 Spend reads like a bill | Spend hints say how it's counted: "at the shadow price, not a bill" or "at the config's prices: an estimate, not a bill". The metrics note says spend is counted the way budgets count it, and that the ledger is the record | Overview and Usage hints; `wording.test.tsx` › spendBasis |
| ux-9 Providers can't say which provider is flaky | Four facts: Attempts, Answered, Failed N (x%) in the bad tone above 0, Skipped. Shares leave out attempts the caller walked away from. The hints are visible text, not titles | Failed fact and visible hint; `wording.test.tsx` › ProviderCounts |
| ux-10 Models leads with targets a caller can't send | The lead names the routes a caller sends as `model` (from the config). Below `sm`, the Runs column is hidden (it's on Providers); the empty table says why | The lead; `wording.test.tsx` › modelsLead |
| ux-12 Budgets can't say how close a cap is | A "Spent today (UTC), all tenants" tile: the cost counter from 00:00 UTC to the current second, whatever the range. It says "Below every cap" only when all tenants together are under the smallest cap, which is a true bound; per-tenant balance still needs the gateway's endpoint | The tile and its hint; `prometheus.test.ts` › today's spend; `wording.test.tsx` › budgets |
| ux-14 Answer streams off-screen on a phone | Already fixed by P1-7 (§16): the answer sits under Send below `lg` | P1-7's test |
| ux-15 Key field hidden with keys on | With keys on in the config, the Key field sits after Message, outside More options, and says the gateway checks keys. The Tenant field says the key decides the tenant. The 401 text says where to paste a key | `playground-key.test.tsx`; `playground.test.ts` |
| ux-16 Make and Revoke carry on with keys off | The banner says how to turn keys on (`"auth": {}`, the database URL, a restart). Make and Revoke say what they do while keys are off. The banner is a caution (warn rule and icon, body text in the text colour); the fixture notes are plain text under the amber badge (visual-13) | The three lines |
| ux-17 Nothing says what to do after the create command | A line under the command: the key is printed once, how a caller sends it, and the rotation steps | The line, once a tenant is named |
| ux-20 One set of terms | "Request log" everywhere (nav, title, README, docs); an attempt that failed says "failed", not "broke"; the failover method is worded one way (`METHOD`: "continues the text", past "continued the text") in the route chain, the playground and the charts | Heading, nav link, no "broke"; `requests.spec.ts`; `playground.spec.ts` |
| ux-21 Time windows read as tokens | "the last hour", "the last 7 days" in hints and headings | `budgets-view.test.tsx` |
| ux-22 "1 providers" | Counts take the right noun ("2 routes, 1 provider", "3 targets") | Settings |
| ux-23 Freshness isn't shown | Each metrics page says "as of 12:44:14" beside the range; Settings says "Checked just now · every 15 s" | Five pages; Settings; `wording.test.tsx` |
| ux-24 Small copy fixes | Settings' gateway line; the palette's copy-error toast carries the command; the break panel arms and disarms ("Armed: …", "Disarm", "Don't break (disarm)"); placeholders read as examples ("e.g. acme", "default (if empty)"); one precision per cap column; tables say why they're empty | Disarm, placeholder, cap decimals |
| ux-25 Honesty edges | Routing and Budgets date the config they show and say the gateway runs the config it started with; the log's time column says local time; bars past the limit fold into "Other (n)" | Caveat, column name; `series.test.ts` |
| visual-13 Amber notices stack up | As in ux-16 | As in ux-16 |
| visual-18 Route names sans on Routing, mono elsewhere | Routing card titles are mono | — (style) |
| visual-19 Failovers plain on Routing, violet on Overview | The Routing count takes the failover colour above 0 | — (style) |
| visual-23 Equal bars swap order | Bars sort by value, then by name | `series.test.ts` |

**Changed requirements.** Three earlier tests asserted the old words and now assert the new ones: the log's outcome filter and badge ("Failed", "failed ·" for "broke"), the playground's failover detail ("the next model continued the text" for "carried on by prefill") and its armed line ("Armed: … will …"). The nav and page title are "Request log".

**After batch 2:** Playwright, four projects, **209 of 209** (8.1 min; 179 before plus 10 new tests in three projects); Vitest **114 of 114** in 20 files; typecheck and lint clean. Each new browser test failed on the code before batch 2; the Key-field test failed on the playground before it.

### 18.4 Batch 3: layout

| Finding | Fix | Test |
|---|---|---|
| visual-5 The backdrop competes with content | The backdrop is in the page, not fixed: it scrolls away with the header area, 16 rem tall, and fades out before the first card. Two tracks instead of four. The signals move in container units, so they meet the switch at every width. Below `md` only the glow is left, so no track crosses a control | Not fixed, and moves up on scroll; at 390 px no signal is drawn |
| visual-6 Squeezed between 768 and 1023 px | The sidebar is a sheet below 1024 px (it was 768). The page header stacks title, lead and controls until `xl` | At 960 px the nav opens from its button, the freshness line sits under the title, no sideways scroll; at 1280 the nav is in view |
| visual-7 Route chains wrap and strand a connector | A chain is all in a row or all in a column, chosen by its own width (container queries); the width a row needs grows with the number of targets. "Local only" is a line under the chain, not a step in it | At 768 px each chain's targets share one top or one left; `layout.test.tsx` › rowFrom |
| ux-11 The request log scrolls sideways at 1280 px | Route and target share one column ("Route → target": "relay → fake · primary"). With fixture rows, the request-log gap notice (short form) sits under the pager | The Took header is inside 1280 px; the merged cell; the notice |
| ux-13 The break panel comes after the request | The break panel comes first, in the order of the task. It aims at the first target of the route picked in the form, and says when a pick would wait ("relay tries primary first; backup only answers if primary breaks.") or never fire. The armed line sits beside Send, and clears only when the armed model is the one called first. The page knows on the server whether a local stack is set, so the panel (or the note) is in place on the first paint | Panel order, default model, the warning, the armed line in the Send row (the scenario call is answered by a stub, so no break is left armed); `layout.test.tsx` › breakWarning; the P1-13 layout-shift test at 390 px |
| ux-18 The Keys table scrolls sideways on a phone | Below `sm`, one card per key: status and prefix, tenant and routes, limit, label and age, with Revoke… in view. `DataTable` takes a `stacked` view and keeps its search, sort and pages | At 390 px the list, status and prefix first, no sideways scroll; `layout.test.tsx` › DataTable; `keys-view.test.tsx` |
| ux-19 Settings tables cut off on a phone | Below `sm`, Data sources and Environment are cards, with the detail (why a source is down) in view. The fixtures line is plain warning text that wraps, not a pill | At 390 px four source cards with detail; the fixtures line inside the screen; no sideways scroll |
| visual-16 Source badges shout | A source is a quiet mono label, with a dot that pulses when live; a fixture stays an amber pill. The open page is marked in the nav with a 2 px signal rule and a signal-coloured icon | The label has no border and is upper case; the fixture pill; the active item's 2 px rule |
| visual-17 Corners and dark fields | One radius, 6 px (`--radius: 0.375rem`). Dark-mode fields sit on the page background, not a see-through tint | `--radius` |
| visual-21 Uneven stat tiles | The Overview tiles are 2 to a row, 3 from `md` and 6 from `2xl`, so each hint has room and a row doesn't stretch around one long hint | At 1280 px, two rows of three |
| visual-22 Bar labels crowd out bars on a phone | Labels get at most 40% of the chart's width (and never more than 210 px). The chart passes its width to the option it builds, in 16 px steps | `layout.test.tsx` › labelWidth, and the label width Bars builds for a 326 px chart. No browser test: the local model names are short, so the old 210 px never crowded a bar there, and a browser check passed on the old code too |
| visual-25 Section heading and the gap notice | The Budgets refusals heading is an eyebrow (mono, 11 px, upper case). The gap notice sits on the card colour. The "Needs:" endpoint is a block under its label, not chips that wrap | The heading's style; the notice's background matches a card's |

**Changed tests.** Two tests now look for the copy in view: the phone cards on Settings repeat the config line and the gateway line, hidden at desktop width (`review-p2.spec.ts` › ux-22). In `keys-view.test.tsx`, jsdom draws both the phone list and the table, so Revoke is clicked in the table, and the list is checked for the same button. The first full run caught a layout shift of 0.171 on the playground at 390 px (P1-13), caused by the break panel moving to the top and appearing only after the status check. The fix is the server-side "stack set" flag above.

**After batch 3:** Playwright, four projects, **245 of 245** (8.9 min, development server; 209 before plus 12 new tests in three projects); Vitest **123 of 123** in 21 files; typecheck and lint clean. Each new browser test failed on the code before batch 3. So did the unit tests for `rowFrom`, `breakWarning`, the bar label width and the stacked list; the two that check a table without a stacked view are guards and pass on both.

### 18.5 Batch 4: charts

| Finding | Fix | Test |
|---|---|---|
| visual-9 Chart colours follow rank, not the model | One colour order from the config: models in the order the routes try them (primary, backup, last-resort), routes in config order (`modelOrder`, `routeOrder`, `useColorOrder`). Every chart keyed by model or route takes its colour from it, and lines and legends read in that order. Bars by model (time to first token, attempts, spend, tokens) take the model's colour, so a model is one colour across a page. Failover reasons and token types take the colours after the models', so no colour means a model in one chart and something else in the next. "Other" is the secondary ink; a key missing from the config takes the last slot its chart leaves free | `chart-colours.test.tsx` renders Overview, Providers, Usage and Routing with a config and compares every chart's colours; `charts.test.tsx` › colour slots and order; on Usage, input and output share no colour with the models (browser) |
| visual-10 Single-series bars are the loudest ink | A bar chart that names no model or route (requests by outcome) is drawn in a new neutral (`--chart-neutral`). Bars are at most 16 px thick, 45% apart, rounded 3 px at the tip, 28 px a bar. The failover and budget bars keep their tones | The outcome bar's fill is the neutral, not chart-1 (browser); bar thickness and height (`charts.test.tsx`) |
| visual-11 Live and healthy are green | A live source is the signal cyan (text in `--primary`, its AA step); a connected source's dot is cyan. Green is left for outcomes: answered, went well, egress allowed | The live label's colour is `--primary`, a status dot's is `--signal` (browser); `charts.test.tsx` |
| visual-12 Too much breathes at once | The live labels no longer pulse. A status dot pings only when asked (`pulse`), and only the sidebar's do, at 3.2 s. This replaces the pulsing live dot from visual-16 | No endless animation in the page content outside the backdrop, and the sidebar ping takes 3.2 s (browser) |
| visual-14 Time-series details | 24-hour times on the axis and in the tooltip ("28 Dec, 13:05", as the tables write it, built from Intl's parts so WebKit matches); the day and month on the axis when the window spans more than 36 hours. 24 px of room on the right, so the last label isn't cut off. A plain legend when four names or fewer fit on one row, a paged one past that. Reason names were already plain (§18.3) | Every chart's text inside its SVG, no AM or PM, on four pages; the tooltip gives today's date (browser); `charts.test.tsx` |
| visual-20 The logo's colours tell a different story | The mark runs in signal cyan and, after the break, carries on in failover violet: the backdrop's story. The tile is dark in both themes, so the mark takes the dark theme's tokens. The faint stub of the old track is gone from the 18 px mark, and the favicon hides it below 20 px with a media query in the SVG; the home-screen icon keeps it | `charts.test.tsx` › the mark's strokes; the favicon's colours and media query |
| visual-24 Isolated points vanish, and a violet slot is a category | A point with a gap on both sides gets a 5 px dot in its line's colour (a second, silent series, left out of the tooltip). Categories use chart slots 1 to 5 only: slot 6 is a green (good), 7 a violet (failover), 8 a red (error), and a status colour is never a series' colour. Charts fold past five series into "Other" | `charts.test.tsx` › isolated points, the dot series, the tooltip, folding at five |

**Where the fixes differ from the review's suggestions.** The review offered folding at six or swapping slot 7; slot 6 is a green that sits beside the "good" line on Overview, so categories stop at five. A key missing from the config takes a free slot rather than the neutral, so two such keys in one chart stay apart. Route bars on Usage stay neutral: there, a route's colour would repeat a model's. The last time label is kept inside by room on the right rather than right-aligned, since a right-aligned label sits off its tick. For the logo the review offered documenting cyan as an exception; the violet option was taken, and it is easy to reverse.

**Known limit.** Five colours can't cover every model and every reason on one page. With three models, Overview has two colours left for reasons; a third reason takes a free slot, which can be a model's (here, last-resort's teal). Each chart's legend and table view still name every line.

**Found along the way:** BUG-19 (the tooltip time) and BUG-20 (repeated axis labels), in the bug table. One rate format (`perMinute`, two significant figures under 10) replaces four.

**Changed tests.** `series.test.ts` folded at eight; it now folds at five.

**After batch 4:** Playwright, four projects, **260 of 260** (9.8 min, development server; 245 before plus 5 new tests in three projects); Vitest **145 of 145** in 23 files; typecheck and lint clean. Each new browser test failed on the code before batch 4, and so did each test in `chart-colours.test.tsx` (the Routing one only once its test config listed routes out of alphabetical order). `charts.test.tsx` imports helpers the old code doesn't have, so on the old code it fails to load.

### 18.6 Batch 5: motion and performance

| Finding | Fix | Test |
|---|---|---|
| visual-8 The hand-over doesn't land | The chip in the answer uses the switch glyph from the route chain (`SwitchGlyph`) instead of "⇢" and draws in left to right in 320 ms instead of popping. A ring on the answer box fades once in 1.2 s, keyed on the hand-over count so each new one replays it. The caret carries on in violet after a hand-over. The model chain above the answer uses the same glyph instead of "→" | The chip draws in and holds the glyph and the model, through the real gateway (`playground.spec.ts`); `handover.test.tsx`: glyph, ring and violet caret while streaming, and none of them before a hand-over |
| visual-15 Motion is too slow | Two shared durations in `@theme`: fast 160 ms (a menu, a fade, a chevron) and move 320 ms (a sheet, the sidebar, content rising in), with one curve (`ease-arrive`). Cards rise 4 px in 320 ms (was 8 px in 520 ms) and follow each other by 40 ms, at most 160 ms (was 50 ms, at most 300 ms). Charts draw in 450 ms (was 700). The sidebar, sheet, dialog, menus, popover, select and loading fade use the tokens | A card's rise takes 0.32 s and no stagger passes 0.16 s (browser) |
| a11y-19 The Playground re-renders everything per token | The run list is read only by the answer column (`AnswerColumn`), so a token no longer re-renders the break panel or the request form. The timeline and each history row are memoised. Stream events are applied once per animation frame (`lib/frame-batch.ts`), and flushed before the run ends, stops or fails | 40 tokens in one chunk: 43 store updates before, under 8 now, with all the text kept (`runner-batching.test.tsx`); the batcher itself |
| a11y-20 Polling ignores the time range | A metric view asks again just after its range's next step (`metricsPollMs`): 15m and 1h every 30 s as before, 6h every 3 min, 24h every 10 min, 7d every hour, never sooner than 30 s. The server already rounds a window's end down to a whole step, so the extra polls returned the same answer (19 in 20 at 24h, 119 in 120 at 7d). Data stays fresh for a step, so returning to the tab doesn't refetch it. Budgets stays at 30 s: its "spent today" tile runs to now. The step table moved to `lib/contracts.ts`, shared by server and client. Each view's lines and bars are memoised (`useLines`, `useBars`) on the parts of the answer TanStack Query keeps when they don't change, so a poll that changed nothing doesn't redraw a chart | `polling.test.tsx`: the schedule for each range, the 30 s floor, Budgets; on Overview, Providers and Usage, a poll that changed nothing hands every chart the same build |
| a11y-21 Bundle size | Motion is gone (four packages): the hand-over, ring and timeline steps are CSS. The command palette (cmdk) is its own chunk, loaded at the first open or when the pointer or focus reaches the Search button. The ECharts chunk starts loading when the chart module loads, beside the page's first data request, instead of after the data. ECharts drops the reference-line module nothing used | Bundle numbers below; the palette's browser test opens it by shortcut and by button |
| a11y-22 Fonts | IBM Plex through `next/font/local`, from the fontsource packages' files. The Latin sans (45 KB) is the one preload; while it loads, text shows in Arial resized to Plex's metrics. Latin Extended is its own face, fetched only when a page has such a letter; mono (14 and 15 KB) isn't preloaded | One font preload, the Latin sans, and no Latin Extended file on an English page (browser) |
| a11y-23 The animations never let the compositor rest | The header has no backdrop blur (95% opaque instead). The glow behind the page title is still. The backdrop's two signals pause when it scrolls out of view (an IntersectionObserver sets `data-paused`) | No backdrop filter on the header, no animation on the glow, the signals pause when scrolled away and run again at the top (browser) |

**Before and after.** Production build on this machine, Chromium at 1280 × 900, against the local stack. Single runs, so a few milliseconds either way is noise.

| Page | JS before (KB, gzip) | JS after | First chart before (ms) | After (two runs) |
|---|---|---|---|---|
| Overview | 498 | 489 | 384 | 258, 382 |
| Providers | 497 | 489 | 203 | 181, 159 |
| Routing | 497 | 489 | 209 | 190, 183 |
| Usage | 496 | 488 | 288 | 184, 209 |
| Budgets | 322 | 509 | no data | no data |
| Models | 311 | 307 | — | — |
| Requests | 324 | 320 | — | — |
| Keys | 330 | 327 | — | — |
| Playground | 365 | 322 | — | — |
| Settings | 295 | 290 | — | — |

- **JS:** 3 to 9 KB less on every page but Budgets, and 43 KB less on the Playground (Motion). Budgets now loads ECharts (about 190 KB) even when it has nothing to draw, because the chunk starts loading with the page; it is the same cached file the other chart pages use. zod is still 38 KB on every page (see below).
- **First chart:** sooner on all four chart pages with data, in both runs.
- **Fonts:** one preload (none before); the same three files load (sans 45 KB, mono 14 and 15 KB). LCP stays between 68 and 148 ms.
- **Idle compositing**, Overview, 3 s, in one build with the old header blur, drifting glow and never-paused signals put back by a style tag (median of five; headless Chromium composites in software, on the viz thread):

| | Old CSS | Now |
|---|---|---|
| At the top: viz thread + compositor thread | 1,000 + 36 = 1,036 ms | 596 + 114 = 710 ms (−31%) |
| Scrolled to the bottom | 58 + 78 = 136 ms | 56 + 67 = 123 ms (−10%) |
| Animations running, top / scrolled | 6 / 6 | 5 / 3 |

  Paint and layout stay at zero. Frames don't stop, scrolled or not: the sidebar's three status dots ping (3.2 s, kept by visual-12), and any running animation keeps the compositor producing frames.
- **Playground**, three answers of about 4.4 s each from the fake provider: main-thread work 340–372 ms before, 267–301 ms after; style recalculations 170–178 before, 192–207 after (the CSS animations); script under 10 ms in both. This stream sends a token every 25 ms or so, slower than a frame, so batching has nothing to merge here. It counts on a burst: 40 tokens in one chunk were 43 store updates, now under 8.

**Where the fixes differ from the review's suggestions.** visual-8 and visual-15 are CSS animations rather than Motion, so Motion could go (a11y-21). For a11y-19, RunForm and BreakForm aren't memoised: once the answer column reads the runs, a token doesn't render them at all. For a11y-20, the server doesn't share results between tabs (the review's optional step). For a11y-21: zod stays, and `zod/mini` would mean rewriting every schema in `lib/contracts.ts`, which the server shares; `radix-ui` isn't added to `optimizePackageImports`, because the package declares no side effects, so the production build already drops what isn't imported. The palette loads at the first open, as the review asked; an early version also fetched it when the browser went idle, which on this machine was before the page settled, so it saved nothing.

**Found along the way:** BUG-21 (the lone-point dots from visual-24 never drew in a browser), BUG-22 (the provider cards grew when their counts arrived) and BUG-23 (the sources table on Settings, still open), in the bug table.

**Changed tests.** `playground.spec.ts` looked for "⇢ backup"; it now checks the hand-over chip (visual-8 above).

**After batch 5:** Playwright, four projects, **269 of 269** (9.4 min, development server; 260 before plus 3 new tests in three projects). The first full run had one failure: ux-13 in Firefox timed out waiting for the network to go quiet, behind a status request the browser never reported as finished. It passed 5 of 5 on its own and in the second full run, like the WebKit one in §16.8. Vitest **158 of 158** in 27 files; typecheck and lint clean. Each new browser test failed on the code before batch 5 (run with Motion put back, then removed again). So did every test in `runner-batching`, `polling` and `handover` except the batcher's own, and the line-chart test in `echarts-setup.test.tsx`; the bar-chart test there is a guard and passes on both.

## 19. The bento Overview (F-28)

**Asked for:** 22 Dec 2026, after the P1 pass. **Built:** 28 Dec, as its own change after the five P2 and P3 batches. It got the same checks as the P1 pass (layout shift, axe, touch sizes, contrast), and the front-end standard's pre-ship review by the three UI roles. Every finding from that review is fixed before the commit, or listed in §19.4 with the reason it isn't.

### 19.1 Design

**Who and which tasks.** The operator opens Overview first. They want four answers, in this order: is the gateway all right in this window, did failover save answers, what did it cost, and where to look next. The old page answered them as a row of six equal tiles and four equal charts, so nothing came first.

**The grid.** Container queries size it by the room the content has, so the sidebar can be open or shut. It is 2 columns on a phone, 6 from 42 rem of content and 12 from 56 rem. Cells only span; they never move. So the reading order is the visual order at every width, which a test checks at 360, 768, 1280 and 1680 px.

| Width | Hero | Tiles | Mid-answer failovers | The two charts |
|---|---|---|---|---|
| Wide (12 columns; 1280 px with the sidebar open) | Half the width, two rows tall | 2 × 2 beside it, both rows the same height | Full width: the summary beside the chart | Side by side, plots bottom-aligned |
| Middle (6; 768 px) | Full width: the share beside how requests ended | 2 × 2 under it | Full width: the summary beside the chart | One per row |
| Phone (2; 360 px) | Full width, stacked | 2 to a row | The summary above the chart | One per row |

**The cells.**
- **The hero.** "Went well (SLI)", now a heading. The share is in the largest type on the page. Beside it, a chip gives the verdict in an icon and words: On target, Below target, Nothing to judge, or Couldn't judge. Under the share, a hint explains it in counts: "40 of 42 judged requests went well, and 17 requests were excluded. The target is 99.5% of judged requests over 30 days (docs/slo.md)." Below that is how the window's requests ended. That used to be a bar-chart card; it is now text rows with a thin bar under each (`MiniBars`), and each outcome carries its SLI class ("answered · good", "caller left · excluded"), so the rows add up to the share. A soft tint 14 rem wide sits behind the chip; on the full-strength tints every text is at least 5.3:1 in light and dark.
- **Four tiles:** Requests, Spend, Duration p95, Fallbacks.
- **Mid-answer failovers,** the product's one idea, across the whole width. Beside the chart (above it on a phone), a summary gives the count in the failover violet, what a failover is, why they happened (each reason in its colour from the chart), and a link to failovers by route.
- **Requests a minute by SLI class,** and **time to first token p95 by model.**

**One new query:** the failovers counter split by reason (`sum by (reason) (increase(failoverlm_failovers_total[…] anchored))`). It is the same counter as the count, so the reasons add up to it. It reads the same samples as the count, in 0.2–0.4 ms at 1 h and 3–4 ms at 7 d on this machine, in parallel with the page's other queries.

### 19.2 The pre-ship review

Three reviewers ran read-only. Each had the code, the screenshots and the running console, but not the builder's conclusions:
- UX research and UX writing;
- visual and motion design;
- accessibility (WCAG 2.2 AA) and front-end performance.

They simulated states in the browser (a failed query, zero traffic, seven outcomes, a slow answer, forced colours, 200% zoom, text spacing) and measured geometry, contrast and layout shift.

| Review | P1 | P2 | P3 | Fixed | Partly fixed | Not done (§19.4) |
|---|---|---|---|---|---|---|
| UX research and writing | 1 | 7 | 3 | 6 | 4 | 1 |
| Visual and motion | 0 | 6 | 3 | 8 | 0 | 1 |
| Accessibility and performance | 0 | 4 | 6 | 10 | 0 | 0 (one note, no action) |

Some findings were in two reviews: UX-1 = A11Y-1 and A11Y-2; UX-8 = A11Y-3; MOT-1 = PERF-1; MOT-2 = PERF-3. Counted once, that is 1 P1, 13 P2s and 11 P3s. Every P1 and P2 is fixed; three P2s (UX-4, UX-6, UX-7) only in part, and the parts not done are product choices (§19.4).

### 19.3 Each finding and its fix

| Finding | Fix | Test |
|---|---|---|
| **UX-1 (P1), A11Y-1, A11Y-2.** A failed query read as "nothing happened": the chip pulsed for ever when the share's query failed; "No requests in this window" sat beside "Requests 54"; a failed count showed 0; "None in this window" sat beside a chart full of failovers | A failed query is never a zero, a "none" or a verdict still loading. The chip says "Couldn't judge", the share and any failed count or tile show "—", and a failed breakdown says "Couldn't load: its query failed (the notice above says why)" | `overview-bento.test.tsx`, "a query that failed": the share, the breakdowns and the count, a tile |
| UX-2 (P2), A11Y-4. The chip and the hint both gave the verdict, and "Below the SLO" read as a breach although the SLO is judged over 30 days | The chip says "On target" or "Below target". The hint gives the counts and the 30-day target, and doesn't repeat the verdict | `fields.test.tsx` sloHint; the chip words in `overview-bento` and a11y-16 (browser) |
| UX-3 (P2). The outcome rows didn't add up to the share. "abandoned" showed as the machine word, and every row began "chat ·" | Each row carries its SLI class. "abandoned" reads "gave up waiting" (BUG-24). The kind shows only when the window has more than one | `overview-bento`: the rows, the kind, "gave up waiting" |
| UX-4 (P2). Outcomes were cut to five, so a rare bad one went into "Other", and the table with the machine values was gone | Every outcome is listed, as the old chart did (up to 12). The machine value is in each row's title. **Partly fixed:** a value you can see without a pointer is a product decision (§19.4) | `overview-bento`: eight outcomes, none folded |
| UX-5 (P2). On a phone the failover card's description sat right above the count and read as "16 a minute" | "How many, why, and when in this window" | — (words) |
| UX-6 (P2). Failovers and fallbacks were apart, and the page's lead said they count saved answers, which they don't (one answer can fail over twice) | The lead says "mid-answer failovers and fallbacks". **Partly fixed:** Fallbacks stays a tile (§19.4) | — (words) |
| UX-7 (P2). The page didn't say where to go next | The failover summary links to Routing ("Failovers by route"). **Partly fixed:** no Spend → Usage link (§19.4) | `overview-bento`: the link |
| UX-8 (P2), A11Y-3. Heading navigation skipped the hero | "Went well (SLI)" is an h3 | `overview-bento`: the heading |
| UX-9 (P3). With no traffic, nothing told a first-time operator what to do | The empty hero says "Send one from the Failover playground", with a link. **Partly fixed:** the failover card's three zeros stay (§19.4) | `overview-bento`: the empty state |
| UX-10 (P3). The failed-query notice showed code names ("goodRatio") | Each query has a name in words ("the share that went well") | `overview-bento`: the notice's text |
| VIS-1 (P2). Cells of awkward heights: in the middle layout two tiles beside the row-spanning hero were 42% empty; in the wide one the two tile rows were 140 and 156 px | In the middle layout the hero takes the whole width, with the share beside the outcomes, over a 2 × 2 block. In the wide one, the two rows beside the hero share its height equally | `bento.spec.ts`, at 768 px; visual-21 (changed, §19.5): the four tiles one height |
| VIS-2 (P2). The hero's first line sat 10 px lower than the tiles', and its text edge 5 px inside the card below | The hero has the tiles' padding, and the chip's negative margin keeps it from making the label row taller | screenshots |
| VIS-3 (P2). When one card's description wrapped, the two charts side by side didn't line up (20 px at 1280) | The plot sits at the bottom of its card (`ChartCard`), so the plots in a row line up | screenshots |
| VIS-4 (P2). The reason bars were all violet beside a chart that draws the reasons orange, pink and teal | Each reason's bar takes its line's colour in the chart (the same slots, `colorSlots`). The rule and the count stay violet | `chart-colours.test.tsx`: each bar's colour equals its line's |
| VIS-5 (P3). The tint grew with the cell (330 px at 1440) and read as a cloud in dark | A fixed 14 rem circle behind the chip | screenshots |
| VIS-6 (P3). Two edges in one grid: the hero and tiles had a border inside the box, the cards a ring outside it | The hero and the tiles (`StatTile`, every page) use the cards' ring | screenshots |
| MOT-1 (P2), PERF-1. The page moved when the numbers arrived: the hero grew 22 px at 1280 and 17 px at 390, and everything below it moved | The loading hint is an invisible sentence as long as a real one; the chip, reasons and badge placeholders are the final sizes (3 rows; a 26 px chip; the source badge 16 px, every chart card) | layout shift below; P1-13 on every page |
| MOT-2 (P2), PERF-3. When the numbers arrived, the grid was thrown away and built again, so every cell played its entrance a second time and the charts started over (BUG-25) | `DataState` puts the loading state and the data at the same place in the tree; a skeleton that is the content's own component is updated | `components.test.tsx`: the same element before and after |
| A11Y-4 (P3). The failover count was read as a bare number after the chart's toggles | A hidden "Mid-answer failovers:" before it | `overview-bento`: its text |
| A11Y-5 (P3). Long reason labels were cut off in the 15 rem summary, with the full text only on hover | The labels wrap | `overview-bento`: no truncation |
| A11Y-6 (P3). In forced colours the bars turned into the track's colour | The fill takes the text colour (`CanvasText`) | `overview-bento`: the class |
| A11Y-7 (P3, before this change). With wider text spacing at 320 px a tile's value was cut off: "$0.0029" in a 104 px box (WCAG 1.4.12) | Tile values wrap instead of truncating (BUG-26) | — (every tile) |
| PERF-2 (P3). Every poll rendered the whole grid again | `MiniBars` and `StatTile` are memoised; with the same breakdown and the same text they don't render again. The charts already didn't redraw | — |

**Layout shift after the fixes,** Overview with its numbers held back 3 s (Chromium, real local traffic):

| Width | Score | The hero, loading → loaded | Same element after? |
|---|---|---|---|
| 1280 | 0.004 | 304 → 292 px | yes |
| 768 | 0.0004 | 196 → 196 px | yes |
| 390 | 0.012 | 317 → 280 px | yes |
| 390, a quiet window (one outcome, no failovers, like CI) | 0.009 | 317 → 248 px | yes |
| 1280, a quiet window | 0.006 | 304 → 292 px | yes |

The reviewers measured lower scores before the fixes (0.0004 to 0.004). The reason: the old page built new elements when the data came, and new elements don't count as a shift. Now the same elements stay, so their moves count. What still moves is the lists, whose length depends on the window (three placeholder rows; one to twelve real ones). All five cases are far under the 0.1 limit.

### 19.4 Not done, and why: for the product owner

These are design choices rather than defects, so they wait for Harshan.

1. **The machine values in the outcome rows (UX-4).** Each row's raw value ("abandoned · bad") is in its title, which needs a pointer. Two options: a Words / Values toggle on the hero, like the charts' Chart / Table; or a small mono second line under each label, which makes the hero taller.
2. **Fallbacks inside the failover card (UX-6).** Fallbacks stays a tile. It sits just before the failover card in reading order at every width, and the grid's balance depends on four tiles.
3. **A Spend → Usage link (UX-7).** Not added: one link per card keeps the tiles quiet, and Usage is one step away in the sidebar.
4. **Three zeros on a quiet window (UX-9).** "0", "None in this window" and the chart's "No mid-answer failovers in this window" are each true of their own element. Hiding the reasons block when there are none would move the chart on a phone.
5. **"Went well (SLI)" or "Good requests (SLI)" (UX-11).** The label is kept. The hint now says "judged requests went well", which ties it to the chart's good, bad and excluded.
6. **The placeholders' pulse (MOT-3).** It loops only while loading and stops under Reduce motion, like every skeleton in the console. No change.

PERF-4 was a note: the new query is cheap, and the page draws one chart fewer (3, not 4). Overview's JS gains about 1 KB (`MiniBars`) and three icons.

### 19.5 Changed tests

| Test | Why it changed |
|---|---|
| visual-10 (browser) | It found the neutral bars in Overview's "Requests by outcome" chart, which is now text rows. It now checks Usage's "Spend by route" bars; the outcome rows' neutral is checked in `chart-colours.test.tsx` |
| visual-21 (browser) | It counted tiles three to a row in the old grid. It now checks the finding itself in the new one: the four tiles in two rows of two, all the same height |
| visual-14, the tooltip (browser) | The chart it hovers is below the fold at 1280 px now; it scrolls the chart into view first |
| a11y-16 (browser) | The words that say whether the window meets the target moved from the hint to the chip |
| `chart-colours.test.tsx`, Overview | There is no outcome chart to read colours from; it checks the rows' neutral and that each reason's bar matches its line |
| `fields.test.tsx`, sloHint | The hint gives counts and the target, not the verdict |

### 19.6 Results

**Before commit:** Playwright, four projects, **290 of 290** (10.2 min, development server; 269 before, plus the 7 new bento tests in three projects). Vitest **179 of 179** in 28 files (158 before; 21 new); typecheck and lint clean. **Old-code check:** with the change stashed, 19 of the new and changed Vitest tests and 9 of the browser ones failed. The `MiniBars` tests passed, because the component is a new file the stash leaves in place.

Axe (wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa) passes on Overview in light and dark. The reviewers ran it 12 times: light and dark, at 1280, 390 and 360 px, with real data and with the verdict forced to meets, below and none. Nothing scrolls sideways from 320 to 2200 px. Every control is at least 44 × 44 px on touch.

Screenshots (local test logs): `bento-before-*`, `bento-v2-*` (before the review), and `bento-v3-*` (after), at 360, 768, 1280 and 1680 px, plus dark at 390 and 1280. The phone screenshots are full-page captures, and they catch the charts mid-redraw. Scrolled into view, the lines draw normally (`phone-sli-390.png`).

## 20. The second review round

**Scope, decided by Harshan on 29 Dec:** v1.1 is all three parts: this console, routing by task difficulty, and tools over MCP. The three blocked console pages (Request log, Budgets' balance, API keys) ship as known gaps. The Overview's machine values come as a Words / Values toggle (§19.4, item 1).

**Held:** 29 Dec 2026, on the console after the bento Overview (§19). The same three reviews as §19.2 ran again, read-only, on the whole console: UX research and writing; visual and motion; accessibility (WCAG 2.2 AA) and front-end performance. Each re-checked its first-round findings, then looked for new ones. Every new finding is fixed in this change, or listed in §20.4 with the reason it isn't.

### 20.1 What the re-check found

- **First-round findings:** all fixed except four marked "partly". Each partly-fixed one came back as a new finding and is fixed here: SLO wording (UX2-1), the Models prices on phones (UX2 #10), the playground announcements (A11Y2-10) and the NotConnected surface (VIS P1-2 note).
- **Axe:** 0 violations on 40 scans (10 pages, light and dark, 1280 and 390 px). **Tab walk:** every page, forwards and back, both widths: no stop hidden or invisible. **Reflow:** nothing scrolls sideways at 320 px or 200% zoom. **Layout shift on load:** under 0.03 on every page.

| Review | P1 | P2 | P3 |
|---|---|---|---|
| UX research and writing | 0 | 3 | 6 |
| Visual and motion | 0 | 3 | 10 |
| Accessibility and performance | 2 | 4 | 7 |
| **Total** | **2** | **10** | **23** |

### 20.2 Each finding and its fix

**Batch 1: the P1s and P2s, and the P3s that touched the same code**

| Finding | Fix | Test |
|---|---|---|
| **A11Y2-1 (P1).** No visible keyboard focus in forced colours (2.4.7): the focus rings are box-shadows, which forced colours remove, and the sidebar's `outline-hidden` painted a transparent outline | One global rule: in forced colours, `:focus-visible` gets a 2 px `Highlight` outline. The sidebar's `outline-hidden` applies only on focus, so at rest there's no outline | `review-r2` A11Y2-1: the Search button, the prompt and a sidebar link, each solid and at least 2 px; the sidebar at rest has none |
| **A11Y2-2 (P1).** The command palette pointed screen readers at the wrong option after opening, typing or clearing (4.1.2). Cause: cmdk 1.1.1 works out the active option before the options render, and sets `aria-activedescendant` after any prop, so a prop can't fix it | `ActiveOptionSync` reads the highlighted option from the page after each render and sets the attribute from it. The separator is a plain `div` (no `role="separator"` inside a listbox) | `review-r2` A11Y2-2: after opening, typing "dark" and clearing, the attribute names the highlighted option |
| A11Y2-3 (P2). "Clear filters" dropped focus to the page (2.4.3) | Focus goes to the search box | `review-r2` A11Y2-3 |
| A11Y2-4 (P2). "Break it" dropped focus while it armed | `aria-disabled` while busy, not `disabled`, so it keeps focus | `review-r2` A11Y2-4 |
| A11Y2-5 (P2). A pressed toggle looked like the others in forced colours (1.4.11) | Pressed toggles take `Highlight` and `HighlightText` | `review-r2` A11Y2-5 |
| A11Y2-6 (P2). Theme menu items, Overview's two links and the sheet's home link were under 44 px on touch | 44 px minimum on touch for all of them | `mobile` A11Y2-6 |
| UX2-1 (P2). The chip said "On target", but the target is judged over 30 days and the chip judges one window | "Meets SLO" / "Below SLO"; the hint says "this chip judges this window only" and names the window | `review-r2` UX2-1; `fields`, `overview-bento` (changed, §20.3) |
| UX2-2 (P2). Links between pages dropped the picked window: Overview at 6 h → Routing showed 1 h | `useRangeHref`: a link to a page that has a range keeps `?range=` | `review-r2` UX2-2 |
| UX2-3 (P2). The Budgets heading said "in the window" over today's spend | "Spend today, and refusals in the window" | `review-r2` UX2-3; `review-p2` (changed) |
| VIS2-1 (P2). The "Console" crumb sat 12 px high on touch tablets | The crumb link centres its text | `review-r2` VIS2-1 |
| VIS2-2 (P2). On a short phone the nav sheet's status card covered the Tools group, and nothing showed the list scrolls | The status card scrolls with the links on phones, and a fade at the bottom shows while more links are below | `mobile` VIS2-2 (made stricter after the old-code check, §20.5) |
| VIS2-3 (P2). Bar cards beside line charts left 150–200 px empty | Bar cards sit at the top of their card (`align="top"`); on Providers and Routing they get their own row | `review-r2` VIS2-3 |
| UX2-5 (P3). The request log's lead said "each attempt that got an answer", but first-token timeouts are rows too | "Each attempt that started to answer, and each first-token timeout…" | — (words) |
| UX2 #10 (first round, partly fixed). On phones the Models prices started off screen | One phone column, "In / out per M"; provider and routes under the model's name | `mobile` UX2 #10 |
| VIS2-5 (P3). Reason colours collided with model colours and changed between pages | Every failover reason is violet, told apart by its dash; the legend draws each dash | `chart-colours` (changed) |
| VIS2-6 (P3). A failed attempt was violet in the request log and red on Providers | Red, unless a later attempt of the same request is on the page (then it was handed on: violet) | — (screenshots) |
| VIS2-10 (P3), first half. Switching 1 h → 6 h wrapped the hero hint and moved the page 20 px | The hint keeps room for three lines | — (screenshots) |
| VIS2-12 (P3), part. The request list below xl left out "Took" | Added | — |
| A11Y2-11 (P3). At 320 px the Outcome select cut its text | The selects stack below 25 rem | — (screenshots) |
| A11Y2-12 (P3). Tenant and feature showed nowhere at 1280–1535 px | A second line in the Request cell below 2xl | — |
| UX-4 (§19.4, item 1; your choice: the toggle) | A Words / Values toggle beside "How requests ended" | `review-r2` UX-4 |
| BUG-23. The Settings sources table changed its column widths when the status answered | Fixed widths (`table-fixed`) | `review-r2` BUG-23 |

**Batch 2: the remaining P3s**

| Finding | Fix | Test |
|---|---|---|
| PERF2-1. Every 30 s Overview poll rendered the whole page again (498–735 components) | The metrics are read in the traffic section and the freshness line, not the page; the range picker and the chart switch are memoised | — (render counts; no browser assertion) |
| A11Y2-7. The range picker's scroller clipped its focus ring | 3 px of room inside the scroller; a negative margin keeps it in place | `review-r2` A11Y2-7 |
| A11Y2-8. Page changes were silent | "Page N of M" is a status | `review-r2` A11Y2-8 |
| A11Y2-9. The Revoke field raised an error mid-typing | It is judged once left, or when it arrives filled in from a row | `review-r2` A11Y2-9 |
| A11Y2-10. The playground's live region arrived already speaking, and a failure was said twice (a toast and the region) | The region is in the page before the first run, follows the newest run only, and is the one place a failure is announced; the toasts are gone (the answer shows the error) | `review-r2` A11Y2-10 |
| UX2-4. "Not a bill" three times on Usage | The Spend tile says "in the last hour"; the page's note says how spend is counted | `review-r2` UX2-4; `review-p2` ux-8 (changed) |
| UX2-6. With Prometheus down the route cards still said "Live · Prometheus" over dashes | "No live numbers: Prometheus didn't answer (details below)." | `review-r2` UX2-6 (a simulated error) |
| UX2-7. The failover and fallback definitions were hover-only | One visible line above the route cards; the hidden "(in the window, from Prometheus)" is gone | `review-r2` UX2-7 |
| UX2-8 and VIS2-7. Bar labels cut off ("relay · connection lost · continu…") | Routing's bars are by route and reason (the method is in the chain); bar labels get half a wide chart, up to 280 px. Rows that differ only in a label left out add up into one bar | `review-r2` UX2-8; `layout` (changed) |
| UX2-9. Copy nits | "off; those pages explain the gap instead"; "4 keys", "3 models", "3 caps"; the Tenant and Feature placeholders one word; with auth off, "This gateway doesn't check keys (no auth section), so leave it empty."; the timeline says "Failover: from → to"; "e.g. flm_live_AbC12xYz"; Routing's "Went well" to two decimals | `review-r2` UX2-9; `review-p2` ux-24 (changed) |
| VIS2-4. The pressed chart/table switch was the heaviest ink on every card | A tint and a 2 px underline; the range picker keeps the inverted look | `review-r2` VIS2-4 |
| VIS2-8. The chain glyph sat 18 px above the boxes' midline, and one page mixed a column and a row | An empty cell as tall as the label above the glyph centres it; the page's longest chain sets the width every chain turns into a row | `review-r2` VIS2-8 |
| VIS2-9. Scrolled text showed through the header; outline buttons were the brightest block in the dark header | The header is opaque; dark outline buttons use the card colour | `review-r2` VIS2-9 |
| VIS2-10, second half. The Fallbacks tile's hint ran to six lines at 360 px | The hint is shorter: "the first target couldn't answer, so a later one did". Not clamped as suggested: a clamp with a hover title hides the end on touch | — (screenshots) |
| VIS2-11. On phones Send scrolled the answer to the bottom of the screen; the history row cut the prompt to three words | The answer's top comes into view (phones only); the route and failovers wrap under the prompt | `review-r2` A11Y2-10 and VIS2-11 |
| VIS2-12. A lone provider card left half its row empty | It takes the whole row | `review-r2` VIS2-12 |
| MOT2-1. Below xl the backdrop's tracks brushed the stacked header | Tracks from xl | `review-r2` MOT2-1 |
| VIS P1-2 note. NotConnected sat on a translucent surface | `bg-card` | — |
| **BUG-27 (found by the first full run).** Disarm didn't cancel an armed break: the fake provider queues scripted answers, and the control port added the disarm behind the break | Arming or disarming replaces what was scripted (`web/scripts/local-stack.ts`; the gateway's test fake is unchanged) | `review-r2` BUG-27: arm, disarm, send, 0 failovers. On a fresh stack with the old script it got 1 |

### 20.3 Changed tests

Each changed because the finding changed what is right, not to make a test pass.

| Test | Why it changed |
|---|---|
| `fields.test.tsx`, sloHint | UX2-1: the hint names the window and says the chip judges it only; it takes the range |
| `overview-bento.test.tsx` | UX2-1: "Meets SLO" / "Below SLO", and the hint's new words |
| `chart-colours.test.tsx`, Overview | VIS2-5: the reasons are all the failover violet, told apart by dash, not by category colour |
| `wording.test.tsx`, the Models lead | UX2-9: "put a route name in the request's model field" |
| `layout.test.tsx`, `labelWidth` | VIS2-7: half of a wide chart, up to 280 px (was 40%, up to 210) |
| `review-p2` a11y-16 and ux-4 (browser) | UX2-1: the chip's words |
| `review-p2` ux-10 (browser) | UX2-9: the Models lead |
| `review-p2` ux-8 (browser) | UX2-4: on Usage the basis note says it isn't a bill; the Spend tile no longer does |
| `review-p2` ux-24 (browser) | UX2-9: the Tenant placeholder is "default" |
| `review-p2` visual-25 (browser) | UX2-3: the Budgets heading |
| `review-fixes` P1-1 (browser) | VIS2-10: Overview's Fallbacks tile has the short hint; the whole definition is checked on Routing's visible line (UX2-7) |
| `review-fixes` P1-4, light and dark (browser) | VIS2-4: the chart switch shows its pressed state with a 2 px underline over a light tint, so the test checks the underline's contrast against the tint (WCAG 1.4.11), not tint against tint. The range picker, Theme and Motion keep the inverted state and the old check. New helper: `underline` in `e2e/helpers.ts` |

### 20.4 Done differently from the review, and why

1. **VIS2-10, the tile hint.** The review suggested `line-clamp-2` with the full text in a `title`. A title needs a pointer, so on a phone the end of the hint would be lost. The one long hint (Fallbacks, six lines at 360 px) is shorter instead, and its full definition is on Routing.
2. **VIS2-8, the chain glyph.** The fix the review suggested (the label out of the flow) would let a long label run under the next box. An empty cell as tall as the label, above the glyph, centres it instead. The cost: a chain in a row is taller by the label's height, with the same space above and below its boxes.
3. **UX2-8, the method.** Routing's failover bars no longer name the method. It is still in each route's chain and in the request log.
4. **PERF2-1.** The render count wasn't measured again in numbers. What changed is structural: a poll now renders the traffic section and the freshness line, not the header, the gateway strip or the routes.

### 20.5 Results

**Before commit:**
- **Playwright, four projects** (Chromium desktop and phone, Firefox, WebKit; 368 tests): **368 of 368** on the development server (11.7 min), and **368 of 368 (10.1 min)** against the production build with `CI=1`. 0 skipped, no retries. 290 before, plus 78: the 25 tests in `review-r2.spec.ts` in each of the three desktop projects, and 3 in `mobile.spec.ts`.
- **The first full run** was stopped at 152 of 365, with 4 failures: the playground's failover test (breaks left queued by earlier targeted runs: BUG-27 and TD-8), and P1-1 and P1-4 in light and dark (requirements changed by VIS2-10 and VIS2-4, §20.3). The run above is the repeat on a fresh stack.
- **Vitest 179 of 179** in 28 files (one changed, `layout.test.tsx`; no new files). Typecheck and lint clean. The production build compiles, TypeScript clean, 21 routes plus the proxy.
- **Axe** (WCAG 2.0 to 2.2 A and AA) passes on all 10 pages in light and dark, in each desktop project: part of the suite (`pages.spec.ts`).
- **Old-code check.**
  - Batch 1, its fixes stashed: 14 of the 15 new browser tests failed. VIS2-2 passed, because the old sheet could scroll too; it now checks the fade and that the status card scrolls with the links, and fails on the old sidebar (TD-7).
  - Batch 2, against batch 1's code: 11 of 12 failed and one skipped. A11Y2-8 skipped itself by looking for the status it checks; it now skips on the pager's Next button, and fails on the old table (TD-7).
  - BUG-27: on a fresh stack with the old script, the disarm test got 1 failover where 0 is right.
- **Screenshots** (local test logs): batch 1's `overview-1280`, `sheet-fade`, `models-360`, `providers`, `settings`, `requests-320`; batch 2's `b2-routing-1280`, `b2-routing-768`, `b2-routing-down-1280` (Prometheus failing), `b2-routing-1280-bars`, `b2-providers-1280` and its dark twin, `b2-overview-360`, `b2-playground-390` and `-sent`.
- **Scans:** gitleaks 8.30.1 on the 45 changed files: no leaks. The attribution, tool-reference, employer-name and local-path patterns: 0 matches in the 990 added lines and in the commit message. No tool-instruction, `.env` or key file staged, and no generated output (build, reports, test results, the handbook's HTML and PDF). The gateway's files are unchanged.
