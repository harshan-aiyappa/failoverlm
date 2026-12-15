# ADR 0008: Provider dialects behind one seam, and Gemini as the second

- **Status:** Accepted, 2026-12-14 (Harshan): built and tested against the fake's Gemini mode
  (cross-dialect failover 0 of 2,400) and checked against Google on the free tier: one recorded stream
  read unchanged, the open questions answered, and Gemini's usage on its ledger row and trace.
  Proposed 2026-12-09; amended at checkpoint 2 and on 14 Dec (the example's 60 s first-token limit).
- **Decides:** where one provider's API stops and the gateway starts, and how the Gemini API is spoken.
  The plan asked for "one more free hosted API with its own dialect" in v1 (`docs/learn/09-build-plan.md`, G2).

## Context

Until S8 every provider spoke one dialect: OpenRouter, Ollama's `/v1` and the fake are all OpenAI chat
completions. The README's problem statement says every provider speaks a different dialect (request
shape, stream format, finish reasons, usage, errors), and one dialect can't show that the gateway
handles it. Of the free hosted APIs checked on 9 Dec 2026, Google's Gemini API still has a free tier and
the most different shape: its own roles, a separate system instruction, the model in the URL, a stream
with no end marker, 20-odd finish reasons, and thinking tokens counted apart from the answer.

Google's terms for the free tier: "Do not submit sensitive, confidential, or personal information to the
Unpaid Services", and free-tier prompts and answers may be used to improve Google's products and read by
human reviewers. The paid tier says the opposite.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **A dialect is two functions: the request it builds and the stream parser it returns** (`src/providers/dialect.ts`). A provider names its dialect in config (`"dialect": "gemini"`; default `openai`). | Everything after the first byte (chain, timers, breakers, hold-back, continuation, money, telemetry) already works on normalised stream events, so it stays dialect-free, and a stream that breaks on one dialect can continue on another. | Features one dialect has and the other doesn't (tools, Gemini's own continuation token) need a wider seam when they come. |
| 2 | **HTTP statuses are read the same way for every dialect, except error bodies a dialect knows** (amended 11 Dec 2026). Gemini's 400 whose `ErrorInfo` reason is `API_KEY_INVALID` acts as a 401: the chain moves on, and `provider_auth_failed` is logged. | A 429 is a quota, a 5xx is the target's health, a 400 is the request. But Google answers a bad key with 400 `INVALID_ARGUMENT`, reason `API_KEY_INVALID` (checked 11 Dec 2026 with a made-up key), and a 400 that stopped the chain would let one bad key take a whole route down. | A dialect reads at most 16 KB of an error body, and only the reasons it lists; any other 400 is still the request's fault. |
| 2a | **A dialect may read a 429 to say whose limit it is** (added 15 Dec 2026). OpenRouter passes on the limit of the company serving one model with the same status as its own limit on the key. When the body names the upstream provider and there are no `X-RateLimit-*` headers, only that model rests and the walk goes on to the next one, even on the same account. Anything else, unreadable bodies included, rests the account as before. | On 14 and 15 Dec both free gemma-4 models were refused while another free model on the same key answered: resting the account skipped a target that worked ([record](../measurements/2026-12-15-rate-limits.md)). The account stays the default because resting too much costs a fallback, and resting too little keeps calling a provider that said stop. | A route with several models on one account may now make one call to each before it leaves the account. The body gets 1 s to arrive; `limit_source`, the clearest sign, isn't in OpenRouter's documentation for a 429, so if it goes away the gateway reads the documented `provider_code`, and without either rests the account. |
| 2b | **The Gemini dialect reads the wait in a 429's body** (added 15 Dec 2026): the `retryDelay` of a `google.rpc.RetryInfo` detail, a protobuf Duration such as `"77186s"`. The Retry-After header is still read for every dialect. **With both, the longer wait is used;** with one usable, that one; with none, the 30 s default. The result is held to 1 s to 10 min as before. | Google's 429 sends no Retry-After, so the gateway rested it for 30 s and called it again every 30 s while Google had said 21 hours. Both values mean "wait at least this long", so the longer one keeps both. | A wait that's longer than needed rests Gemini for up to 10 minutes for nothing (seen once, 15 Dec: Google answered a direct call about 10 s after a 429 that asked for 10 minutes or more; [record](../measurements/2026-12-15-rate-limits.md)). `RetryInfo` is in Google's public error definitions but not in the Gemini API's own pages. |
| 3 | **System messages become `systemInstruction`, in order; user and assistant become `user` and `model` turns; turns in a row from one side are merged.** A request of system messages only becomes one user turn. | The OpenAI shape allows system text anywhere; Gemini has one system instruction and needs at least one turn. | A system message in the middle of a conversation loses its position. |
| 4 | **The key goes in the `x-goog-api-key` header, never the URL; the model goes in the path, escaped.** | URLs end up in logs and traces. | — |
| 5 | **Finish reasons map onto the three callers know:** STOP → stop; MAX_TOKENS and CONTINUATION → length; SAFETY, RECITATION, LANGUAGE, BLOCKLIST, PROHIBITED_CONTENT, SPII and the image ones → content_filter. **Any other reason (OTHER, MALFORMED_RESPONSE, MISSING_THOUGHT_SIGNATURE, a value added later) is an error,** so an answer cut off that way after some text fails over like any other broken stream. A refused prompt (`promptFeedback.blockReason`, no candidates) is a content-filtered empty answer, and the chain moves on. | Callers already handle stop, length and content_filter. An unknown reason treated as a finish would pass a cut answer off as complete. | A reason Google adds later fails over until it's mapped. |
| 6 | **The stream ends cleanly only on a mapped finish reason and no error before it.** | There's no `[DONE]` in this dialect; the body just ends. | — |
| 7 | **Output tokens are the answer's plus the thinking (`candidatesTokenCount + thoughtsTokenCount`); input adds tool-use prompt tokens. The count is taken from the finish only.** A stream that breaks gets the gateway's labelled estimate, as in the OpenAI dialect. The count is believed only if `promptTokenCount` is there and every count sent is a whole number, 0 or more; otherwise the estimate is used (amended 9 Dec 2026: a missing prompt count was read as 0, which under-bills). Thought parts are never sent to the caller. | Thinking is billed as output: leaving it out would understate cost (the README's "reasoning models spend hidden tokens you still pay for"). A running count from part way through would be presented as exact when it isn't. | A broken Gemini stream's thinking isn't in its estimate. Whether `maxOutputTokens` bounds thinking isn't stated in the reference, so a hold (which reserves `max_tokens` of output) may be short for a thinking model; checked with the first real calls. |
| 8 | **Prefill on a gemini target is refused at startup; it continues by instruction.** | Google's reference doesn't say a closing model turn is continued, and ADR 0003 sets prefill only where it's been checked. | Gemini joins need the join cleaner (exercise 3). |
| 9 | **Free tier, synthetic data only.** Gemini routes keep `personalData: "redact"` (the default), and nothing employer-derived or personal is sent to the free tier. | Google's free-tier terms (above). | Real-traffic numbers on Gemini wait for a paid key, which isn't in the budget (0). |
| 10 | **The fake provider speaks the Gemini dialect on `/v1beta`, with every failure scenario,** and a scenario field for thinking tokens. | Every reliability number is measured through the fake; a second dialect without it would be untested where it matters. | The fake's Gemini is built from the same reading of the reference as the adapter: it proves the gateway is consistent with that reading, not that the reading is right. A recorded real stream closes that gap: `test/fixtures/gemini-flash-stream.sse`, 14 Dec. |

## Consequences

- `config/failoverlm.gemini.example.json`: a `gemini-free` route, Gemini first and local mistral behind it.
  Needs `GEMINI_API_KEY` (AI Studio, free); the model name is checked against AI Studio's free tier at the time.
- Unknowns to check with the first real calls, all answered by 14 Dec (below): the status a bad key gets
  (decision 2), whether `usageMetadata` comes on every event or only the last, how errors arrive inside a
  stream, whether `maxOutputTokens` bounds thinking (decision 7), and the temperature range.
- Newer Gemini models ignore `temperature` and `top_p`, and Google says they will refuse them later. The gateway
  forwards only what the caller sent; if they start returning 400, that becomes a per-model rule in config.

## Checkpoint 2 (11 Dec 2026)

Decided after the walkthrough of S8 (Stop 17), and built:

1. **A dialect may read its own known error bodies** (decision 2, amended above). The status a bad
   key gets, the first of the unknowns under Consequences, is answered: 400 with `API_KEY_INVALID`.
2. **A 400 stops the chain within one dialect and moves on to another.** A request one API
   refuses as malformed will be refused by every target of that API, so they're skipped (logged
   `skipped_rejected`); a target of another dialect gets its turn, since the request it gets is
   built differently. With no other dialect left, the caller gets the 400
   (`upstream_rejected_request`), and the message says no other target with the same API was tried.
3. **Thinking is a sign of life.** Parsers in both dialects give a fifth event, `thinking`, with no
   text (OpenAI-style `delta.reasoning`, `reasoning_content` or `reasoning_details`; Gemini's thought
   parts). It restarts the first-token and token-gap timers, so a model that reasons for a while
   isn't cut as stuck; the route's deadline still bounds the request. A first-token timeout after
   thinking says so ("thought, then sent nothing for … ms").
4. **The hold stays `max_tokens`** (decision 7's open question): thinking counts inside it, as both
   APIs document, and an overrun is charged at settle and logged as `hold_overrun` (ADR 0004).
   Reasoning tokens are recorded on the ledger row.
5. **The real stream:** Harshan makes a free AI Studio key (in `.env` only, never committed), and one
   stream with synthetic text is recorded as a fixture for the contract test's to-do. Until then
   every Gemini number is against the fake.

## First real calls (14 Dec 2026)

Nine calls with a free AI Studio key and synthetic text, every request built by `buildGeminiCall` or sent
by the gateway ([record](../measurements/2026-12-14-gemini.md)). `gemini-flash-latest` was served as
`gemini-3.8-flash`.

1. **The recording** (`test/fixtures/gemini-flash-stream.sse`): two events, the whole answer in the
   first, the finish in the second with an empty text part and a `thoughtSignature`. The parser reads it
   unchanged: one delta, `stop`, usage 22 in and 249 out (18 answer + 231 thinking), ended cleanly.
2. **`usageMetadata` comes on every event** (8 of 8): the answer count grows, the prompt and thinking
   counts are there from the start. The parser keeps the last and reports it with the finish.
3. **No error arrived inside a stream.** Two 503s ("high demand") and a 400 came as HTTP statuses with
   JSON bodies before any event, and the chain reads them by status. Error events inside a stream
   stay handled from the reference (fake-provider tests).
4. **`maxOutputTokens` bounds thinking:** at 40, 34 thinking + 2 answer tokens and `MAX_TOKENS`.
   Decision 7 and checkpoint 2's hold of `max_tokens` hold for Gemini: no overrun.
5. **Temperature is 0.0 to 2.0** (the 400 says so); the gateway already allows only that.
6. **Through the gateway:** a Gemini-only route answered with Google's usage on the ledger row (14 in,
   226 out, 209 thinking, inside the 512-token hold) and a two-span trace.

**Found:** on the free tier that day the first bytes came after 31 to 42 s, even for two tokens. The
headers come only when the answer is ready, and thought parts aren't streamed unless `includeThoughts`
is asked for, so checkpoint 2's "thinking is a sign of life" sees nothing before then. With the default
10 s first-token limit, `gemini-free` in the example config failed over to local mistral (a correct
failover, but the route's first target rarely answered at that latency).

**Decided (Harshan, 14 Dec):** in `config/failoverlm.gemini.example.json` only, the Gemini provider's
first-token limit is 60 s and the `gemini-free` route's deadline 120 s. The defaults don't move (10 s per
provider, 60 s per route; `test/config.test.ts` checks both). A real outage still fails over fast:
Google's 503s came back in about 1.5 s, and a status ends the attempt at once; the longer limit only
covers a slow, healthy answer. Checked live with the example config (only its port changed): Gemini
answered `gemini-free` with its first token at 41.8 s, one attempt, no fallback. Given up: when Gemini
hangs without a status, a caller waits up to 60 s before mistral takes over.
