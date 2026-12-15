# The README checked against the code, 2026-12-15

D3 asks for an accurate `README.md`. Every claim in it was checked against the code, the records, GitHub and a
running gateway; the wrong or over-broad ones were corrected, and the setup steps were run from a clean clone.
Code: `main` at 75ed6b7. The branch `docs/d3-readme-corrections` starts from e7b0854, which adds only records.
No code, test, script or config was changed.

**Result: the README on the branch passes the check.** It isn't merged. What wasn't run is listed at the end.
(Merged later the same day: see [On `main`, after the merge](#on-main-after-the-merge).)
A second, independent read of the first corrected draft found three more wrong statements (phone numbers and line
breaks in the redaction, "100 requests in flight", the 30 chats) and several loose ones; its recheck found one
more (an empty answer isn't repaired, it moves to the next model). Each was confirmed against the code or a
record, then fixed.

## What changed, and the evidence

Line numbers are the README's before the change (75ed6b7).

| Lines | Was | Now | Evidence |
|---|---|---|---|
| 35–36 | Agents make "10–30" calls a task; prices change "monthly" | "many"; "often" | No source for either figure in the repo |
| 43 | Speaks "each provider's dialect" | OpenAI-style or Gemini | `src/config.ts:26` |
| 45, 181 | Errors say "when to retry" | Where it can; which errors have `Retry-After` and which don't | `src/chat-handler.ts:470, 643–657, 680, 841–930`; `src/security/keys.ts:147–157`; `src/api/server.ts:236, 245`; `test/chain.test.ts:216–317`; run below |
| 49 | Every request priced | With budgets on, every answered request | `src/chat-handler.ts:114`; `NUMBERS.md:24` |
| 50 | Every request records its prompt version | Every prompt run | `POST /v1/prompts/run` only |
| 51 | Empty, cut-off or invalid answers get a repair | An empty one moves to the next model; on prompt runs an invalid one gets a repair and a cut-off one fails at once | `src/routing/attempt.ts:159`; `src/routing/failures.ts:65–66`; `src/checks/output-checks.ts:51–56` |
| 52, 183–187 | "Personal data" replaced; only names and street addresses get through | The kinds that are, in messages, and what else gets through | `src/security/redact.ts:143–172`; `src/chat-handler.ts:202`; probe below |
| 53, 56 | Every request traced and counted; "every" reliability test uses the fake | Chat and prompt requests; "the" reliability tests | `src/api/server.ts:193, 217–229`; `test/budget-holds.test.ts` |
| 53 | Trace ID on every cost row | With telemetry on, when the trace is sampled | `src/telemetry.ts:105–109`; `src/money/ledger.ts:240`; run below |
| 60–65 | Gemini "slow, and often busy" | A demo at most: the day's latency, timeouts, 503s, 429s and quota, dated | [gemini](2026-12-14-gemini.md) (first bytes 31 to 42 s, then 52.3 s; calls 11 and 12 timed out at 60 s), [fresh clone](2026-12-14-fresh-clone.md) (22 calls, 0 answers); `src/routing/failures.ts:76–86`, `src/routing/retry.ts` (429 and 503 handling) |
| 65–66 | Claude "plugs into the same interface" | Not supported: needs an adapter that isn't built | `src/config.ts:26`; `src/providers/`; `docs/learn/02-on-the-wire.md:85` |
| 68 | v1.1: "a dashboard" | A hosted product dashboard; v1 has no frontend | `docs/architecture.md:168–170`; Harshan, 15 Dec |
| 72–84 | 9 Dec numbers, and numbers from two versions of the code without saying so | 75ed6b7 where it was rerun; † marks the release candidate | [75ed6b7](2026-12-14-main-75ed6b7.md), [failover](2026-12-14-failover-main-75ed6b7.md), [telemetry](2026-12-14-telemetry-main-75ed6b7.md); † rows: [mid-stream](2026-12-14-midstream.md), [cross-dialect](2026-12-14-midstream-cross-dialect.md), [prompts](2026-12-14-prompts-mistral.md) |
| 80 | 504 of 504, "each row also carries its trace ID" | 500 of 500; the trace IDs move to line 83 | `measure:money` runs without telemetry, so its rows have none |
| 81, 83, 84 | 240 runs; 150 requests, 161 rows; 40 tickets | 360 runs; 210 requests, 221 of 221 rows; 60 tickets. Of the 30 chats, 10 failed over part way and 20 started on the second target | The same records |
| 79, 82 | The stuck-budget figure and the prompt comparison don't say how they ran | In simulated time; on local mistral | `scripts/measure-money.ts`, part 5; [prompts](2026-12-14-prompts-mistral.md) |
| 86–89 | Latency "on the final code", from the morning of 14 Dec | The release candidate's, with what was switched off; about half of the 100 requests in flight go through the gateway; not measured again since PRs #27 and #28 | [rc-latency](2026-12-14-rc-latency.md); `scripts/overhead/measure.ts:8–15`; `git diff 3387996 75ed6b7 -- src scripts config`: `src/api/server.ts` and `scripts/gateway.ts` only |
| 95–99 | The 9 Dec chart | The chart measured on 75ed6b7; the same scores and costs as the release candidate's | `2026-12-14-cost-quality-main-75ed6b7.json` and `.svg` agree: 46, 45 and 26 of 60 |
| 103–107 | `docs/decisions/` records what LiteLLM, Portkey and OpenRouter do, checked against their documentation; the stream failure is "hardest to see in their docs" | Both claims gone. What's left: they put many providers behind one API, with fallbacks | No such record exists. See "Other tools" below |
| 115 | A gateway "any app" can use | "other apps" | The request is a subset (below) |
| 123 | PR #5, 8 Dec | 9 Dec | GitHub: merged 2026-12-09 05:15 UTC (80a0ed6). Every other PR date in the table matches |
| 137–171 | No word on the OpenRouter key, Ollama's models, the local-only way, the Gemini route's name or the unread `OLLAMA_BASE_URL` | All of them; and that the free OpenRouter model was rate-limited whenever it was tried | Run below; `src/config.ts:259–261`; [fresh clone](2026-12-14-fresh-clone.md), limitations |
| 164 | 120 prompt runs | 180 | 60 tickets × 3 models |
| 171–173 | "Any OpenAI client works" | The exact fields accepted; what isn't there | `src/api/chat-request.ts`; `test/chat-request.test.ts`; run below |
| 200 | The config's pin decides | Or its canary; with no pin, the latest released version | `src/prompts/registry.ts`, `selectPrompt` |
| 213 | Demos "for each stop" | "for most stops" | `scripts/walkthrough/` has none for stops 1, 4 and 9 |

## The setup steps, run from a clean clone

A new clone, `npm install`, no keys in the environment, `.env` copied from `.env.example`. Ports 8080 and 8787 were
in use on this Mac, so the copies listened on 8099 with the fake provider on 8797; Valkey and Postgres came from
the repo's `docker-compose.yml` as a separate project on other ports, removed afterwards.

| Step | Result |
|---|---|
| `npm run gateway` with the key blank; the same with the budgets and secure configs | Refused, exit 1: `routes.hosted-free: provider "openrouter" needs OPENROUTER_API_KEY, which is not set` |
| The Gemini config with its key blank | Refused, exit 1: needs `GEMINI_API_KEY` |
| A copy of the example config without `hosted-free`, no key | Starts with routes `default` and `test`; `/health` 200; `default` answered by mistral; the README's `curl` example 200 with checked output |
| The example config with a placeholder key | Starts (`hosted-free` not called) |
| Budgets and secure configs without `hosted-free`, stores up | Both start |
| `npm run money:rebuild -- --dry-run` | Refused with the key blank (it reads the budgets config); exit 0 with the local copy |
| `npm run keys -- create --tenant demo --routes test --rate 60` | Key shown once; its route 200, another route 403, another tenant's header 403, no key 401 |

## `Retry-After`, error by error

| Error | Status and code | `Retry-After` |
|---|---|---|
| Unknown field; a 400 from the provider | 400; 400 `upstream_rejected_request` | none |
| The route's deadline passed | 504 `deadline_exceeded` | none |
| Budget store stopped, no allowance left | 503 `budget_store_unavailable` | none |
| Provider unreachable, nothing known yet | 502 `upstream_unreachable` | none |
| Its circuit open | 503 `no_target_available` | 34 s |
| Every target rate-limited (a 429 without a time) | 429 `upstream_rate_limited` | 30 s |
| Budget used up | 402 `budget_exhausted` | to the reset, midnight UTC |
| A key over its rate | 429 `rate_limited` | 60 s (a key at 1 a minute) |

From the code, not run here: too many refused keys from one address (429) has the header; an answer that broke
part way and couldn't be continued (502) doesn't.

The tests cover the cases that have the header, and the 502 without it. No test asserts that the 504 and the
budget-store 503 have none; this run and the code do.

## Trace IDs on cost rows

| Telemetry | Rows | With a trace ID |
|---|---:|---:|
| Off | 1 | 0 |
| On, every trace kept (the default) | 1 | 1 |
| On, `OTEL_TRACES_SAMPLER_ARG=0` | 1 | 0 |

## What the redaction replaces

The redactor run on one value at a time, synthetic numbers with valid checksums:

| Replaced | Sent as typed |
|---|---|
| Card with spaces, dashes, dots, or every group on its own line | Card wrapped once (`4111 1111⏎1111 1111`), or with dots and spaces mixed |
| Aadhaar with spaces, dots, or every group on its own line | Aadhaar wrapped once |
| Indian mobile with a space, a dot, full-width digits or a zero-width space; Indian landline | Indian mobile wrapped onto a second line, with or without `+91` |
| `+1 415 555 0132`, `+1.415.555.0132`, `+44 20 7946 0958` | `415-555-0132`, `(415) 555-0132`, `030 901820`, `(+44) 20 7946 0958` |
| Email, written normally or spelled out; PAN | — |

The wrapped numbers are a gap in the code, not only in the README: it's in `FAILURES.md`, open. `NUMBERS.md`'s
0 of 34 stands for the 34 forms it lists.

## What an OpenAI client can send

Every accepted field in one request: 200. Refused with a 400 that names it: `tools`, `response_format`, `n`,
`max_completion_tokens`, `user`, `presence_penalty`, the `developer` and `tool` roles, and content as a list of
parts. `GET /v1/models`: 404.

OpenAI's Node SDK (`openai` 7.74.1, in a throwaway folder), with only the base URL and key changed, the fake
provider behind the gateway: a plain chat and a streamed chat with usage both worked; `tools` and
`max_completion_tokens` got the 400; `models.list` and `responses.create` got a 404. One SDK, by hand, once: not
a claim about other clients or versions.

## Other tools

Read on 15 Dec only to check the one sentence the README still makes about them. Each documents fallbacks:
[LiteLLM](https://docs.litellm.ai/docs/proxy/reliability), [Portkey](https://portkey.ai/docs/product/ai-gateway/fallbacks),
[OpenRouter](https://openrouter.ai/docs/guides/routing/model-fallbacks). LiteLLM's page also mentions falling back from
a stream that broke part way, so the README no longer suggests their docs are silent on it. This isn't a comparison.

## Document checks

- `npm run check` with the stores required: 596 of 596 tests, 0 skipped.
- README links: 42 relative, none broken; the 3 outside links answer 200. All 14 npm scripts it names exist.
- `npm run prompts:lock -- --check`: nothing to release.

## Not run, or not verified here

- **`hosted-free` with a real OpenRouter key:** reviewed, not run. The 14 Dec
  [fresh-clone check](2026-12-14-fresh-clone.md) ran the same route with one.
- **The default ports, `docker compose up -d` on them, and the `measure:*`, `eval:prompts` and observability
  commands:** not run today. They last ran on 14 Dec, on 75ed6b7 or the release candidate.
- **Latency after PRs #27 and #28:** not measured. The README says so.
- **Google's and OpenRouter's current limits:** the README gives Google's as a dated observation, and
  OpenRouter's not at all.
- **"Prior work" (the portfolio assistant):** Harshan's own account of another project, not checked from this repo.
- **OpenAI's own API:** never called. The README says so.

## On `main`, after the merge

PR #30 was merged on 15 Dec at 06:27 UTC (61d37ba). The files on `main` are identical to the reviewed
commit, e7f675a. Checked from a fresh worktree of `main`:

| Check | Result |
|---|---|
| `npm ci`, then `npm run check` with the stores required | 596 of 596, 0 skipped; CI on `main` the same (run 49479446760) |
| The README, read in full again | No new correction needed. This includes the empty-answer line, which was fixed after the second reader's last pass |
| Its measured numbers against the records it links | All match |
| Local only, no key: the example config without `hosted-free` | Starts; `/health` 200; `default` answered by mistral; a streamed `test` chat ends with `[DONE]`; the `prompts/run` example 200 |
| The example, budgets, secure and Gemini configs with a blank key | Each refuses to start and names the key |
| Relative links in every Markdown file | 232, none broken |

The gateway used port 8099 and the fake provider 8797, because 8080 and 8787 were in use. The
stores-backed setup, tenant keys and the OpenAI SDK weren't run again: the code and the README are the
same as above. What wasn't run before the merge still hasn't been.
