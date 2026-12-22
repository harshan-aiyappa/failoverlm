# FailoverLM v1.1 console: end-to-end QA report

**Date:** 22 Dec 2026, 16:00–16:50 IST, after the command-palette fix and the browser-test pass.
**Question this report answers:** is the v1.1 console genuinely usable, and what stands between it and a merge?

Every result below comes from a run against the running console, gateway and stores on this machine,
unless its row says otherwise. Where a test used mocked HTTP or labelled fixtures, the row says so, and
such a test is never counted as evidence of backend integration. Logs and screenshots are kept as local
test logs (not committed); their file names are given so a run can be matched to its log.

---

## 1. Executive summary

- **Usable as a local operator view, not ready to merge.**
  - The live pages work end to end against the real v1.0.0 gateway and Prometheus. Their numbers match Prometheus exactly (§5, B2 and F1).
  - A real failover runs through the real gateway in the playground, and the page shows where the answer was handed over.
  - **What holds the merge:**
    - 10 scenarios fail. Every one is an open finding from the UI role reviews: labels, contrast, chart text, layout shift, phone layout, CSP.
    - 6 are blocked by missing gateway endpoints.
    - 11 haven't been tested: keys switched on, real outages, real budget exhaustion, a breaker trip, other browsers, real devices.
- **Automated suites:**
  - Playwright: **32 of 32 passed**, 0 failed, 0 skipped (Chromium, desktop and mobile projects).
  - Vitest: **63 of 63 passed**, 0 skipped.
  - Typecheck and lint, web and repository root: 0 errors.
  - Production build: passes.
- **Scenarios:** 76 planned. **49 PASS, 10 FAIL, 6 BLOCKED, 11 NOT TESTED.**
  - Pass rate of the scenarios that ran: **83%** (49 of 59).
  - Of all planned: **64%** (49 of 76).
- **Bugs fixed in this pass:** 9 product bugs and 3 test defects (§7, §9). One was high severity: the command palette took the whole console down.
- **Open bugs from testing:** 1, low and development-only: a React console error on the 404 page (§7, BUG-10).
- **Open review findings:** 13 distinct P1s (§14).

## 2. Application version, branch and commit

| Item | Value |
|---|---|
| Gateway (backend) | FailoverLM v1.0.0. Tag `v1.0.0` → 1720599, unchanged on `main` (deb7141) |
| Console (frontend) | `web/`, package `failoverlm-console` 0.1.0, Next.js 16.5.3, React 19 |
| Branch | `feature/v1.1-web`, local only, never pushed |
| Commits tested | 1f92a0b, 36cb54b and c1394c4, plus the fixes in the commit that adds this report |
| Remote checked | `main` deb7141 and tag object d1c4953 on GitHub, unchanged (`git ls-remote`) |

## 3. Testing environment and tools

- **Machine:** one macOS laptop. Everything is on loopback (127.0.0.1).
- **Ports:** 51300–51323, chosen to stay clear of the developer's own gateway and stores.
- **Services under test:**

  | Service | Port | What it is |
  |---|---|---|
  | Console | 51300 | `next dev`. Production build checked separately on 51304 |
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
  - Playwright 1.x with Chromium; `@axe-core/playwright` with the WCAG 2.0/2.1/2.2 A and AA tags.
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
| B4 | Charts have a correct text alternative | Each chart's accessible name is its label | ECharts' aria component overwrites the container's `aria-label` with generated text full of raw millisecond timestamps | FAIL | Accessibility review P1 #3 | Real |
| B5 | Loading, empty, not-connected, missing-endpoint and error states | Each state explains itself; error has a retry | All five render as designed | PASS | `components.test.tsx` › DataState | Mock (jsdom, component level) |
| B6 | Loading doesn't shift the layout (CLS < 0.1) | Skeletons the shape of the content | CLS 0.56 on Overview at 390 px (0.17 at 1280); Keys 0.42; Routing 0.31 | FAIL | Accessibility and performance review P1 #9 (measured in dev; the shifts are geometry) | Real |
| B7 | A real outage (Prometheus or gateway down) | "Not connected" states, no crash | Not run | NOT TESTED | — | — |
| B8 | API failures handled in the console's routes | Not connected without Prometheus; unknown views refused | Not-connected envelope returned; unknown view `nope` → 404 | PASS | `api-routes.test.ts`; `curl /api/metrics/nope` → 404 | Mock (MSW) plus Real |

### C. Providers

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| C1 | Provider list and per-provider metrics | Providers from the config, attempts and TTFT from Prometheus | Shown, no errors, axe clean | PASS | `pages.spec.ts`; sweep-2 | Real |
| C2 | Live provider and breaker status | Current breaker state per target | No gateway endpoint (`breaker-state`); the page says so | BLOCKED | `docs/console/integration-gaps.md` | — |
| C3 | Provider models and prices | Same as the gateway reads them | The console's reader equals the gateway's own `parseConfig` on every `config/*.json` | PASS | `config-parity.test.ts` | Real (gateway parser, real files) |
| C4 | An unavailable provider shown on Providers | A breaker trip appears in "breaker changes" | No trip was run | NOT TESTED | — | — |

### D. Routing and failover

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| D1 | Routing configuration loads | Route chains from the config | Shown, axe clean in both themes | PASS | `pages.spec.ts` | Real |
| D2 | Provider priorities in order | Chain order equals the config's | Equal (same parser as the gateway) | PASS | `config-parity.test.ts`; page load | Real |
| D3 | Failover through the real gateway | Primary breaks, backup carries on, the page shows where | "→ fake/backup", "the connection dropped; carried on by prefill", hand-over mark, "Failovers 1" | PASS | `playground.spec.ts` › broken answer | Real gateway, fake provider |
| D4 | A failed provider request is handled | Run continues on the backup; an error event ends a run as failed | Both | PASS | `playground.spec.ts`; `playground.test.ts` | Real plus unit |
| D5 | Retry and circuit breaker | A breaker trip after ≥10 calls with ≥50% failing inside 30 s | Not run through the console. The gateway's own tests cover the breaker | NOT TESTED | — | — |
| D6 | Failover counts read consistently | "Failovers" and "From a fallback" don't contradict | "Failovers 9" beside "From a fallback 0" reads as a contradiction | FAIL | UX review P1 | Real |

### E. Request logs

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| E1 | Logs load from the gateway's ledger | Real attempts, newest first | No endpoint reads the ledger (`request-log`) | BLOCKED | integration gaps | — |
| E2 | Search, filters and paging | Filtered and paged on the server, state in the URL | Outcome filter, next page and clear all work; every row matches the filter | PASS | `requests.spec.ts` | **Fixture** (labelled on screen) |
| E3 | Request details are accurate | Details equal the ledger row | Can't be compared without real rows | BLOCKED | — | — |
| E4 | The table can be scrolled by keyboard | Scrolling container is focusable and named | Focusable region "Attempts" with a focus ring; axe clean | PASS | `pages.spec.ts`; sweep-2 | Fixture |
| E5 | All columns visible at 1280 | No cut-off columns on desktop | Cost and Took are past the edge; reachable only by scrolling | FAIL | Visual review P1 | Fixture |

### F. Usage, cost and budgets

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| F1 | Usage and spend match the backend | Console equals Prometheus for the same window and time | 1h window: spend $0.000674 = 0.000674; output tokens 986 = 986; input 509 = 509 | PASS | Console `/api/metrics/usage` vs `/api/v1/query` | Real |
| F2 | Budget caps | Caps as the config sets them | Shown from the config | PASS | `pages.spec.ts`; `config-parity.test.ts` | Real |
| F3 | Remaining balance and a near-cap warning | Spent, held and left per tenant | No endpoint (`budget-balance`); the page explains the gap | BLOCKED | integration gaps | — |
| F4 | Real budget exhaustion (402) | Refusals charted, page warns | Not run | NOT TESTED | — | — |
| F5 | Missing data is handled safely | No NaN or invented zero | NaN and infinities become "no data"; Fallbacks shows "no data" when Prometheus has no series | PASS | `prometheus.test.ts` › toNumber; B2 | Mock plus Real |
| F6 | Rate-limit panel | Points at real limits | Points at fixture numbers | FAIL | UX review P1 | Fixture |

### G. API key management

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| G1 | Key builder: validation, a safe command, copy | Bad tenant refused; command shell-quoted; copied | "Acme" refused (lower case only); `--label 'it'\''s ours; rm -rf ~'` quoted; clipboard holds the command | PASS | `keys.spec.ts`; `key-command.test.ts` | Real (no fixture) |
| G2 | Revoke from the table | Fills the revoke command with that key's prefix | Filled | PASS | `keys.spec.ts` › revoke | **Fixture** rows |
| G3 | Key list from the gateway | Real keys (prefix, tenant, state) | No endpoint (`key-admin`) | BLOCKED | integration gaps | — |
| G4 | Fixture rows are clearly not real keys | Actions on fixture rows can't be mistaken for real ones | "Revoke…" on a fixture row builds a real-looking command for a key that doesn't exist | FAIL | UX review P1 | Fixture |
| G5 | Secrets are never exposed | No key, token, database or Valkey URL in any response, page or console | 0 matches in all 9 API responses for full keys, `postgres://`, `redis://`, `sk-…`, provider key names, `apiKey`, `password`; 0 console errors on any page | PASS | sec-check; sweep-2 | Real |
| G6 | Keys switched on (401, 403, 429) | Clear errors through the console and the playground | Not run | NOT TESTED | — | — |

### H. Failover playground

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| H1 | Send a request | Streams to "Answer complete" | Completes | PASS | `playground.spec.ts` | Real gateway, fake provider |
| H2 | Provider selection and fallback | Shows which model carried on and why | From, to, reason and method shown | PASS | `playground.spec.ts` | Real |
| H3 | Stop a stream | Stops part way and says so | "Stopped here" | PASS | `playground.spec.ts` › stop | Real |
| H4 | Errors described accurately | Gateway outcomes in plain words; 429 with its wait; no gateway → 502 | All three | PASS | `playground.test.ts`; `api-routes.test.ts` | Unit plus Mock |
| H5 | Can't disturb other traffic | Talks only to the loopback gateway; refuses other sites; break controls only with a local stack | Loopback only; cross-origin POST 403; scenario refused without a local stack | PASS | sec-check; `api-routes.test.ts` | Real plus Mock |
| H6 | The hand-over is visible on a phone | Failover note in view while streaming | Streams below the fold on phones and tablets | FAIL | Visual review P1 | Real |
| H7 | Playground with a key (auth on) | Key held in memory and forwarded | Not run | NOT TESTED | — | — |

### I. Settings and user experience

| ID | Scenario | Expected | Actual | Status | Evidence | Data |
|---|---|---|---|---|---|---|
| I1 | Forms and validation | Field errors shown; bad bodies refused | Key form errors shown; bad POST bodies → 400 | PASS | `keys.spec.ts`; sec-check | Real |
| I2 | Toasts | Copy confirms | "Copied" shown | PASS | `keys.spec.ts` | Real |
| I3 | Command palette | Opens by Ctrl+K and by the Search button; filters; arrow keys move; Enter selects; Escape closes; focus returns; no errors | All, plus navigation to Budgets and switching to dark | PASS | `navigation.spec.ts` › palette; screenshots `palette-1280-dark-search.png`, `palette-390.png` | Real |
| I4 | Selected toggle state is visible | The chosen option stands out | On-state contrast 1.06–1.16:1 (range picker, chart/table, theme, routes) | FAIL | Visual P1 and accessibility P1 #4 | Real |
| I5 | Touch targets ≥ 44 × 44 px | Every visible control on every page, on touch | All pass at 360 px; palette box 44 px on touch | PASS | `mobile.spec.ts`; phone palette check | Real |
| I6 | Mobile and tablet usable | No sideways scroll; navigation reachable | Yes at 360, 390 and 768 | PASS | `mobile.spec.ts`; sweep-2 | Real |

### T. Technical checks

| ID | Check | Result | Status | Evidence |
|---|---|---|---|---|
| T1 | Playwright, full suite | 32 passed, 0 failed, 0 skipped, 1.2 min | PASS | e2e-run5, 16:36 |
| T2 | Vitest | 12 files, 63 passed. **Mocked:** `prometheus.test.ts`, `http.test.ts`, `api-routes.test.ts` (MSW); components in jsdom | PASS | 16:34 |
| T3 | TypeScript and ESLint | `web`: 0 and 0. Repository root (v1 code on this branch): 0 and 0 | PASS | 16:34, 16:36 |
| T4 | Production build | Compiled, TypeScript clean, 21 routes | PASS | 16:36 |
| T5 | Automated accessibility (axe, WCAG 2.2 AA) | 0 violations: 10 pages × 2 themes, plus 3 viewports with every chart table switched on | PASS | `pages.spec.ts`; sweep-2 |
| T6 | Manual accessibility review (WCAG 2.2 AA) | 7 P1 findings open (§14) | FAIL | Accessibility and performance review |
| T7 | Browser console and network | 30 loads, 1,299 requests: 0 HTTP ≥ 400, 0 failed, 0 console or page errors. 85 polls cancelled by leaving a page (expected). The 404 page logs one development-only React error (BUG-10) | PASS | sweep-2; 404 probe in dev and production |
| T8 | Firefox and WebKit | Not run | NOT TESTED | — |
| T9 | Real phone or tablet | Not run (emulated only) | NOT TESTED | — |
| T10 | LCP and INP | Not measured (CLS is B6) | NOT TESTED | — |

### S. Security and reliability

| ID | Check | Result | Status | Evidence |
|---|---|---|---|---|
| S1 | Listens on loopback only | All 10 ports bound to 127.0.0.1 | PASS | `lsof` |
| S2 | Cross-site requests refused | POST from another origin to `/api/playground` and `/api/local-stack/scenario` → 403 | PASS | sec-check |
| S3 | Bad input refused | Bad JSON bodies → 400; unknown metric view → 404; oversized bodies refused | PASS | sec-check; `http.test.ts` |
| S4 | Unsafe user input | Shell quoting can't be broken out of; tenant names held to the gateway's pattern | PASS | `key-command.test.ts`; `keys.spec.ts` |
| S5 | Security headers | `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` present | PASS | `curl -I` |
| S6 | Content-Security-Policy | No CSP header | FAIL | `curl -I` |
| S7 | Console sign-in | None; the console relies on loopback only (`console-login` gap, ADR 0009 Proposed) | BLOCKED | integration gaps |
| S8 | Cross-tenant leakage through the console | Not run: keys were off, and no console page shows per-tenant data yet | NOT TESTED | — |
| S9 | Failed or excessive requests | 0 failed requests in the sweep. Polling load is a review P2 | PASS | sweep-2 |

## 6. Counts

| Group | Scenarios | PASS | FAIL | BLOCKED | NOT TESTED |
|---|---|---|---|---|---|
| A Access | 9 | 8 | 0 | 0 | 1 |
| B Dashboard | 8 | 5 | 2 | 0 | 1 |
| C Providers | 4 | 2 | 0 | 1 | 1 |
| D Routing and failover | 6 | 4 | 1 | 0 | 1 |
| E Request logs | 5 | 2 | 1 | 2 | 0 |
| F Usage, cost, budgets | 6 | 3 | 1 | 1 | 1 |
| G API keys | 6 | 3 | 1 | 1 | 1 |
| H Playground | 7 | 5 | 1 | 0 | 1 |
| I Settings and UX | 6 | 5 | 1 | 0 | 0 |
| T Technical | 10 | 6 | 1 | 0 | 3 |
| S Security | 9 | 6 | 1 | 1 | 1 |
| **Total** | **76** | **49** | **10** | **6** | **11** |

- **Pass rate:** 83% of the scenarios that ran (49 of 59); 64% of all planned (49 of 76). That isn't coverage: untested and blocked areas are listed, not estimated.
- **Automated tests:**
  - Playwright 32 passed, 0 failed, 0 skipped.
  - Vitest 63 passed, 0 failed, 0 skipped.
- **Fixture-based browser tests:** 2 of 32 (`requests.spec.ts`; the revoke test in `keys.spec.ts`).
- **Playwright run history today:**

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
| BUG-09 | Closing the palette drops focus to the page body (WCAG 2.4.3) | `components/ui/command.tsx` | Medium | Fixed (palette); the mobile sheet has the same bug, still open |
| BUG-10 | The 404 page logs "Encountered a script tag while rendering React component" | `next-themes` 0.4.6 with React 19 on the 404 path | Low | Open: development only |

**Test defects:**
- **TD-1:** the Stop test's locator also matched a history entry whose prompt contains "stop". Fixed; Stop is now verified.
- **TD-2:** a new palette assertion looked for the page heading by role while the modal hid it from the accessibility tree. Fixed.
- **TD-3:** a new palette assertion looked for the Search button in a `banner` landmark that doesn't exist. Fixed; the missing landmark is review P2 "landmarks and headings".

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

## 11. Browser console and network findings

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
  - security headers present.
- **Open:**
  - **no Content-Security-Policy** (P2);
  - **no console sign-in.** By design while the console is loopback-only (ADR 0009, Proposed), but it has to exist before the console is reachable from anywhere else.
- **Not tested:**
  - keys switched on (401, 403, 429), and the playground's key path;
  - cross-tenant isolation as seen through the console.

  The gateway's own suite covers its auth and tenant rules (653 tests on `main`). That's v1 evidence, not console evidence.
- **No destructive testing was done.** Nothing ran against anything but the local stack.

## 13. Responsive testing results

| Viewport | Result |
|---|---|
| 360×780 touch | No page scrolls sideways; navigation sheet opens; every visible control is ≥ 44 × 44 px on every page |
| 390 touch, light | 10 pages: no overflow, no errors; axe clean with table views on; palette rows and box 44 px |
| 768 touch, dark | 10 pages: no overflow, no errors; axe clean |
| 1280 light and dark | 10 pages: no errors; axe clean. The request log's last columns need a sideways scroll (E5) |

**Open, from the reviews:**
- the playground's hand-over is below the fold on phones and tablets (H6);
- CLS 0.56 on Overview at 390 px (B6);
- at 768 the sidebar leaves 512 px for content (P2);
- some text truncates at 320 px (P2).

## 14. Remaining issues and backend dependencies

**Open P1 findings from the role reviews.** 13 distinct; the toggle contrast is in two reviews.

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

**Lower-priority findings:**
- UX: 16 P2 and 6 P3.
- Visual: 12 P2 and 9 P3.
- Accessibility and performance: 10 P2 and 5 P3 still open. Touch targets, the eleventh P2, is fixed.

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

**Not yet tested:**
- keys on;
- real outages;
- real budget exhaustion;
- a breaker trip;
- Firefox and WebKit;
- real devices;
- LCP and INP;
- the root-layout error page.

**Also open:**
- **The console isn't in CI.** v1's CI runs only the root checks.
- **Before any push**, commit 36cb54b needs its message and two comments reworded: they name local tool-instruction files. The current tree is clean.
- **BUG-10** (development only).

## 15. Overall readiness assessment

**Ready for local use as an operator view of the live parts.** Overview, Providers, Models, Routing, Usage, the Budgets caps and refusals, the key and revoke command builders, and the playground all work against the real v1.0.0 gateway. The numbers match Prometheus, the failover is real, and the browser shows no errors on any page.

**Not ready to merge or ship as v1.1:**
1. 13 distinct P1 review findings are open, and the front-end standard requires them fixed before merge.
2. Three pages are capped by the backend. The request log, the key list and budget balances can't be live until the gateway has operator endpoints.
3. The paths most likely to fail in real use haven't been exercised: keys on, outages, budget exhaustion, a breaker trip.
4. Only Chromium, only emulated sizes.
5. No CI for `web/`.
6. 36cb54b has to be reworded before the branch leaves this machine.

**Evidence level: Project.** One machine, loopback, synthetic traffic and a fake provider. None of it is production evidence.
