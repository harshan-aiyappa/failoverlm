# Failures

What went wrong while building FailoverLM v1: how each problem was found, what it would have done,
and what fixed it. Open ones say so. Most were found by walking the code stop by stop after the
tests already passed, which is the main lesson of this file.

Status: **Fixed** (with the change and its test), **Decided** (a limit accepted and documented),
**Open** (not fixed yet; tracked in [`COMPLETION_CHECKLIST.md`](COMPLETION_CHECKLIST.md)).

## Open

| What fails | Found | Impact | Plan |
|---|---|---|---|
| An unauthenticated request whose target isn't a path (`GET //`, `//[`, `http://` and seven more) stops the gateway | Release audit, 14 Dec; each of the 10 reproduced on d134c8d: `new URL()` threw `ERR_INVALID_URL` in the request listener, outside any handler, and Node exited | Anyone who can reach the port stops the gateway with one request, no key needed | PR #28, merged 14 Dec (5bac1fa): read the path with `URL.parse`, which returns nothing instead of throwing, and answer 400; 593 of 593 on its branch and in CI; to be verified on `main`, then moved to Fixed |
| A 429 from one OpenRouter free model rests the whole OpenRouter account | R4, 14 Dec: gemma-4-26b's 429 made the next route skip gemma-4-31b and nemotron without trying them ([record](docs/measurements/2026-12-14-fresh-clone.md)) | A route with several free OpenRouter models leaves OpenRouter sooner than it has to: it falls back to another provider if it has one, and answers 429 if it has none (request 3) | Harshan's call: rest the model, not the account, when the limit is upstream (v1.1), or keep and document |
| Google's 429 gives its wait in the body (`RetryInfo`), not in `Retry-After`, so the gateway rests Gemini only 30 s | R4, 14 Dec: the free tier's daily quota was used up; Google's 429 said retry in 77,186 s in its body and sent no `Retry-After`; the gateway reads only the header, so its rest is the default 30 s ([record](docs/measurements/2026-12-14-fresh-clone.md)) | Until the quota resets, a fast, wasted call (0.1 to 0.3 s) every 30 s at most to a provider that has said when it will be back; a route with another target still answers | Harshan's call: read `RetryInfo` in the Gemini dialect, capped at the 10-minute rest (v1.1), or keep and document |

## Fixed

| What failed | Found | Impact | Fix | Evidence |
|---|---|---|---|---|
| Stopping the gateway dropped the SLI count and request span of a request still writing its ledger row | Release-candidate rerun, 14 Dec: `measure:telemetry` counted 211 of 212 in Prometheus; reproduced 2 times in 10, and 10 in 10 with the stop sent the moment the client had read the last answer ([record](docs/measurements/2026-12-14-release-candidate.md)) | Each stop under traffic under-counted the SLI and lost spans; the stores could close under a ledger write and settle (not seen: every row was written) | PR #27 (merged, 7bf023e): the stop waits for every running request to be logged, counted and its span ended (10 s at most, then it logs `stopping_with_requests_running`), then closes the stores and flushes telemetry | On `main`: 212 of 212 counted, 210 of 210 traces with every span ([record](docs/measurements/2026-12-14-telemetry-main-7bf023e.md)); the repro logged 10 of 10; `server-shutdown` tests |
| Holds never expired: a request that crashed between reserve and settle kept its hold forever | Lesson 5 (21% of a cap leaked); S4 (32% with the placeholder) | A budget fills with dead holds and refuses traffic it has room for | Exercise 4: holds stored by id with an expiry; every reserve takes out the expired ones first | 24% → 0% stuck, three runs, 14 Dec ([record](docs/measurements/2026-12-14-money-exercise-4.md)); `budget-holds` tests |
| A settle sent twice counted twice and released the hold twice | Stop 10, 10 Dec | A retried settle doubles the spend and frees another request's room | Exercise 4: a settled marker per hold id; the stored amount is released, never the caller's | `budget-holds` tests, 14 Dec |
| The budget rebuild could count a request twice: a row written before it read the ledger, settled after it wrote | Stop 11, 11 Dec; left open at checkpoint 2 | `money:rebuild` during traffic over-counts, so a customer is refused early | The rebuild marks every attempt it counts as settled, reading ids and sums in one statement | `money-rebuild` tests (3 of 6 fail without the marks), 14 Dec |
| Found in review, before it shipped: the sweep's time bound was a Lua number written into a string, which keeps 14 significant digits | Exercise 4 self-review, 14 Dec | Harmless for today's 13-digit times; a 16-digit time swept a live hold early | The bound is built from the caller's string | A test at 16 digits, which fails on the old line |
| A `[DONE]` followed by a finish event counted as a clean end | S1 spec, 8 Dec | A stream that kept sending after its end marker looked healthy | Anything after `[DONE]` is an error | Commit 910d8f2; `sse-parser` tests |
| Unchecked usage counts (`null`, `"2"`, `-5`) reached the client as exact, and made `settle()` throw | Stop 4 walkthrough, 10 Dec | Wrong token counts shown as exact; with budgets on, the hold stayed stuck | A count that isn't a whole number ≥ 0 is estimated and marked; `settle()` never throws | PR #12; `usage` tests |
| A 429 with no Retry-After rested the account 30 s but told the caller 1 s; an hour-long Retry-After told it 3,600 s, past the 600 s cap | Stop 8 walkthrough, 10 Dec | Callers retried into a rested account, or waited far longer than the gateway would | The gateway reports its own rest, read back from health | PR #13; two tests that failed on the old code |
| The unfinished-word hold-back added +96 / +107 ms (p50 / p95) before the first visible character on real mistral, and the overhead harness couldn't see it (a bare space counted as text) | Stop 6 walkthrough, 10 Dec | The 40 ms overhead target held on the fake only | Hold back only when another target could continue; `firstVisibleMs` logged; the harness times the first visible character | Checkpoint 1, PR #14 |
| Answers with a schema were continued mid-stream, against ADR 0003: 3 of 3 prompt runs continued, an off-list category returned 200 | Stop 7 walkthrough, 10 Dec | Continued JSON broke its schema (0 of 4 valid when continued, 4 of 4 when asked directly) | Schema answers restart, never continue | Checkpoint 1, PR #14 |
| The failover pause was the backup's first token plus a 64-character buffer that bought nothing until the join cleaner existed (about 0.8 s on warm mistral) | Stop 7, 10 Dec | A visible stall at every failover | The cleaner releases text as soon as it can decide | Checkpoint 1; exercise 3 (PR #15) |
| The headline reliability numbers had no dated record: the scripts only printed them | Stop 9, 10 Dec | Numbers with no record behind them | Dated records, rerun at full size | `docs/measurements/2026-12-10-*` |
| Without Docker the summary said "skipped 0" while 19 store tests hadn't run | Stop 9, 10 Dec | A green local run that hadn't tested the stores | `FAILOVERLM_REQUIRE_STORES=1` fails instead; CI requires the stores | CI configuration |
| The offline allowance was per outage, so a flapping Valkey refilled it | Stop 10, 11 Dec | Spend past the cap during repeated store outages | Allowance per hour | Checkpoint 2, PR #16 |
| A 10% input margin was smaller than the token estimator's own error | Stop 10 | Holds too small for the real input | Margin 20% | Checkpoint 2 |
| A first-token timeout wrote no ledger row | Stop 10 | Spend on a timed-out attempt went unrecorded | An estimated, input-only row | Checkpoint 2 |
| A rebuild after a Postgres outage forgot the spend whose rows failed to write | Stop 11 | Spend lost from the budget | `npm run money:replay` loads the `ledger_write_failed` lines first | Checkpoint 2 (40 µ$ recovered in the rerun) |
| Reasoning and cached token counts were always 0; a price id wasn't tied to its numbers | Stop 11 | Wrong cost detail; a changed price could reuse an old id | Reasoning tokens filled, cached column dropped; a prices table refuses a changed price under an old id | Checkpoint 2; `prices` tests |
| The prompt lock stopped accidents, not edits; Windows line endings broke startup; a value could close the `"""` delimiter; the canary was chosen per request | Stop 12, 11 Dec | A released prompt could change silently; one caller saw two versions | CI checks the lock only grows; line endings normalised; `"""` escaped and flagged; canary per caller | Checkpoint 2; `prompts` tests |
| An empty filtered answer never reached the checks; unknown OpenAI finish reasons counted as finished; the registry accepted rules that could never match | Stop 13, 11 Dec | Bad answers returned as 200 | A refusal is the answer (`onRefusal: "next"` per route); unknown finish reasons fail over; impossible rule values refused | Checkpoint 2; `thinking-and-refusals`, `prompts` tests |
| Made-up keys reached Postgres one for one and cleared the whole key cache | Stop 14, 11 Dec | A key-guessing burst, then a Postgres blip, gives every tenant a 503 | Failed keys limited per client address; the cache evicts its oldest entry | Checkpoint 2; `security-parts` tests |
| The rate limit was taken after the body was read and parsed | Stop 14 | Bad requests never counted; a key over its rate still had 1 MB bodies read | The rate is taken right after the key check | Checkpoint 2 |
| A key scoped to one route learned every route from a 404 | Stop 14 | Configuration leaked across tenants | A 404 names only the key's routes | Checkpoint 2 |
| The output checks saw restored personal data (7 words written, 9 checked) | Stop 14 | Word rules failed on text the model couldn't change; error messages quoted real values | Checks run on placeholders; values restored after | Checkpoint 2; ADR 0006 amendment 5 |
| Listening on `0.0.0.0` with no keys was accepted; egress missed `[::ffff:169.254.169.254]` and `[fd00:ec2::254]`; `bearer` in lower case was a 401 | Stop 14 | Anyone on the network could name their own tenant; the metadata service reachable in IPv6 form | Non-loopback host refused without keys; IPv6 metadata forms refused; the scheme read in any case | Checkpoint 2; ADR 0006 amendments 6–8 |
| An outage the callers give up on didn't show: every request the caller closed was excluded from the SLI | Stop 15, 11 Dec, on real Prometheus (5 callers left after 500 ms on a 3 s first token) | During an outage that makes callers time out, the good-request ratio and every burn-rate query read empty | Exercise 7: a caller that leaves before any of its answer arrives is `abandoned`, and bad; leaving mid-answer stays excluded (`docs/slo.md`) | `telemetry` test (fails on the old line), and the burn-rate test where the same outage pages as `abandoned` and pages nobody as `client_closed`, 14 Dec |
| The root span ended when the caller left, dropping the handler's summary event | Stop 15, 11 Dec | Traces of abandoned requests lost their outcome | The root span ends after the handler (5 of 5 keep the summary) | Checkpoint 2; `telemetry` tests |
| A key for a tenant with no budget counted as the caller's error | Stop 15 | An operator's mistake hidden in the SLI | `tenant_not_configured` counts as bad; such tenants listed at startup | Checkpoint 2 |
| Pinned prompts served on models nobody evaluated; two open labels were wrong; the eval's judge copied the rules by hand | Stop 16, 11 Dec | A pin could move on evidence from one model; the judge could drift from the prompt | Evaluate on every model a route can serve before a pin moves; t04 and t06 relabelled; the judge reads rules from the prompt file | Checkpoint 2; `npm run eval:prompts -- --route <name>` (a script, no automated test) |
| Gemini had never been called for real | Stop 9 and Stop 17 | The second dialect was tested only against the fake's reading of Google's reference | Checked against Google with a free key (14 Dec): the reading held; the parser reads the real stream unchanged; the open questions answered | `stream-contract` test on the recording (fails if thinking isn't billed); [record](docs/measurements/2026-12-14-gemini.md) |
| On the free tier Gemini's first bytes came after 31 to 42 s, past the 10 s first-token default, so the example `gemini-free` route failed over to local mistral | First real Gemini calls, 14 Dec | The example route's first target rarely answered (the failover itself was correct) | The example config gives the Gemini provider 60 s and the route 120 s (Harshan, 14 Dec); the defaults stay 10 s and 60 s | `config` test pins both; live: Gemini answered the example route at 41.8 s, no fallback |
| A bad Gemini key's 400 took the whole route down; any 400 from the first target stopped the chain | Stop 17, 11 Dec | One misconfigured target ended every request on the route | `API_KEY_INVALID` acts as a 401; a 400 skips only the rest of its dialect | Checkpoint 2; `gemini` tests |
| Personal data in disguise went through: 15 of 15 forms (dots, line breaks, zero-width spaces, full-width characters, internationalised and spelled-out addresses) | Exercise 6, 14 Dec, writing the attacks | Card, Aadhaar, email and phone values reached the provider | Detectors search a folded view mapped back to the typed characters; grouped splits; Unicode and spelled-out addresses | PR #19; 15 → 0; [record](docs/measurements/2026-12-14-security-exercise-6.md) |
| The email pattern took quadratic time: 80,000 letters took 3.9 s on the event loop (a message may carry 200,000) | Exercise 6, 14 Dec, timing the redactor on long inputs | One request could stall every other request in the process for about 25 s | Every repeat bounded; 23 ms worst case; a test fails above 500 ms | PR #19; `redact` tests |
| The planted-data test searched raw JSON, where a line break is `\n`: a line-broken card could never have been seen | Exercise 6, 14 Dec | A passing test that couldn't fail for that case | The test searches the decoded, folded text the provider receives | PR #19 |

## Decided (accepted limits)

| Limit | Why it stays | Where |
|---|---|---|
| Names and street addresses pass the redaction | Regular expressions can't find them; entity recognition (Presidio) is the fix, not in v1 | ADR 0006 |
| The suspicious-input flags are overfit: 14 of the 15 cases they were written beside, 4 of 8 new ones | They decide nothing; tuning them to the new cases would overfit again | ADR 0006, decision 8 |
| A caller chooses its own feature label, so feature caps stop accidents, not a determined caller | The key fixes the tenant; the feature is the caller's description of its spend | Checkpoint 2 |
| Breaker state and rate limits are per process | Up to 10 calls per process to a dead target; acceptable for a handful of instances | ADR 0002, ADR 0006 |
| "look at google dot com" is redacted as an address | Over-redaction costs the model a few words and the caller gets them back; under-redaction sends a value to a provider | ADR 0006, amendment 9 |
| Reliability is measured against the fake provider | Real providers can't be made to fail on command; joins and evals use real local models | NUMBERS.md |

## Plan and process

| What slipped | Found | What changed |
|---|---|---|
| The kickoff post and going public, planned for 8–13 Dec, didn't happen | 14 Dec audit | One ship post with the repo going public the same day (decided 14 Dec) |
| README and the ADR index drifted from the code (the build status still listed done exercises as missing; two README lines claimed more than v1 does) | 14 Dec audit | Corrected with the completion documents |
| The 14 Dec audit missed the open rebuild double count at first | Re-reading the checkpoint 2 notes the same day | Added to the checklist (F15) before the audit was acted on |
| After checkpoint 1 the overhead harness measured a one-target route, which no longer holds back the last word: its +2 ms first token described neither a route with a fallback nor the 9 Dec number | 14 Dec latency rerun (first token fell from +7 to +2 ms; traced to d1e9282) | `--fallback` added; both kinds of route measured and recorded (+7.4 / +9.0 ms with a fallback) |

## Lessons

1. **The walkthroughs found what the tests didn't.** Every stop from 4 to 17 turned up something with
   the suite green. A test checks what its author thought of; reading the code end to end checks the
   rest.
2. **A test can be unable to fail.** The planted-data search couldn't see a line break; the overhead
   harness counted a space as text. When a number looks good, ask what the measurement can't see.
3. **Caller text reaches every regular expression.** An unbounded repeat on input someone else
   controls is a denial of service; bound every repeat and time the worst input, not a typical one.
4. **Retries need idempotency in the store, not in the caller.** A settle can arrive twice and a
   rebuild can race traffic; only a marker the store keeps makes the second one harmless.
5. **Measure on the real thing once.** The hold-back cost 5 ms on the fake and about 100 ms on
   mistral.
