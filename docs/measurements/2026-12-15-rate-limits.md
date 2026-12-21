# What a 429 says in its body, 2026-12-15

The fresh-clone check ([R4](2026-12-14-fresh-clone.md)) found two things the gateway missed, both in the body of
a 429. One OpenRouter free model's 429 rested the whole OpenRouter account, so the route's other models were
skipped without being tried (part 1). Google's 429 says how long to wait in its body, not in `Retry-After`, so
Gemini rested only the default 30 s (part 2). Harshan approved both fixes for v1. Measured on `main` at 427bcdd plus the branch `feature/v1-three-decisions`, Apple M4, Node
24.14.1. Every prompt sent to a real provider was the same synthetic line: "Reply with the single word OK."

## Part 1: whose limit it is (OpenRouter)

### What OpenRouter sends

Two direct calls on the free tier at 06:55 UTC, one to `google/gemma-4-26b-a4b-it:free` and one to
`google/gemma-4-31b-it:free`, got the same answer: HTTP 429, no `Retry-After`, no `X-RateLimit-*` header, and
this body (one of the two; the account id removed, `raw` and `remedy_hint` cut):

```json
{"error":{"message":"Provider returned error","code":429,"metadata":{
  "raw":"google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream. …",
  "provider_name":"Google AI Studio","is_byok":false,"provider_error_code":"429",
  "limit_source":"upstream_provider_shared_pool","remedy_hint":"…"}}}
```

OpenRouter's documentation ([limits](https://openrouter.ai/docs/api/reference/limits),
[errors](https://openrouter.ai/docs/api/reference/errors-and-debugging), read the same day) describes two kinds:

- **Its own limit on the key** (free models: 20 requests a minute, 50 or 1,000 a day): the 429 carries
  `X-RateLimit-Limit`, `-Remaining` and `-Reset`.
- **The upstream provider's limit,** passed on: `error.metadata.provider_code` holds the provider's own code
  "when available". `Retry-After` is optional.

`limit_source` and `provider_name` are in the real 429s but not documented for a 429.

### The rule

| The 429 | Rests |
|---|---|
| No `X-RateLimit-*` header, and `limit_source` starts with `upstream_provider` | That model |
| No `X-RateLimit-*` header, no `limit_source`, and a `provider_name` or `provider_code` | That model |
| Anything else: OpenRouter's own limit, another `limit_source`, no metadata, not JSON, cut short, another server | The account, as before |

Unchanged: the rest's length (Retry-After, 1 s to 10 min, 30 s without one), no retry of a 429, the breaker
ignoring it, the shared deadline, and the budget hold taken for each call and released when it fails.

**No storm.** The walk goes over the route's targets once, so one request makes at most one call per target
that isn't resting. Three models all limited: 3 calls for the first request, and none for the next ten.

### Live, through the gateway

A gateway on port 8099 with three free OpenRouter models on one key, two requests (07:15:57 and 07:15:59 UTC):

| Request | gemma-4-26b | gemma-4-31b | nemotron-3.5-lightning | The caller got |
|---|---|---|---|---|
| 1 | real 429 in 553 ms, rests (`restScope: model`) | real 429 in 201 ms, rests (`model`) | answered, first text at 1.07 s | 200 in 1.9 s |
| 2 | skipped | skipped | answered, first text at 3.3 s | 200 in 3.3 s |

Before the change, the first 429 would have rested all three and request 1 would have been a 429 (read from the
code and the fake-provider tests below; the old code wasn't run against OpenRouter again).

### Tests

`npm test`; the new ones are in `rate-limits`, `money-gateway`, `openai-compatible`, `routing` and
`fake-provider`. With the old source, 11 of the new tests in the first two and `routing` fail. Two of those
only check new things (the `restScope` log field, and the wait for a stalled body); the other nine cover the fix.

- The next model on the same account answers in the same request; the request after that skips only the limited one.
- The limited model is called again when its rest ends.
- The same in the middle of an answer: the continuation moves on to the next model of the account.
- OpenRouter's own limit still rests every model on the key. So does a plain 429 (the old tests, unchanged).
- A 429 whose body never ends is given up on after 1 s, not the 10 s first-token limit, and rests the account.
- Money: the limited model's hold is released, the next model is charged once, and a next model the budget
  can't cover still isn't called.
- Nothing from the provider's error body reaches the logs or the caller.

### Limits

- One account, one day, one upstream provider behind both 429s. OpenRouter's own limit (the `X-RateLimit-*`
  kind) was not met live: only its documented form is tested.
- A request may now spend one call on each limited model before it finds one that answers. OpenRouter's pages
  don't say whether a refused call counts toward the daily free limit.
- If OpenRouter drops `limit_source`, `provider_name` and `provider_code`, the gateway goes back to resting the
  account.
- `X-RateLimit-Reset` says when OpenRouter's own limit ends, and the gateway doesn't read it: without a
  `Retry-After`, that 429 still rests the account 30 s at a time.
- Scope is read for OpenRouter only. Gemini's 429 also names a per-model quota, but still rests the account.

## Part 2: how long to wait (Google)

### What Google sends

The 429 of 14 Dec (10:33 UTC, the free tier's 20 requests a day used up): no `Retry-After` header, and in
`error.details` a `google.rpc.RetryInfo` with `"retryDelay": "77186s"`, 21 hours. The Gemini API's own pages
don't describe it. Google's public error definitions do
([error_details.proto](https://github.com/googleapis/googleapis/blob/master/google/rpc/error_details.proto)):
"Clients should wait at least this long between retrying the same request." In JSON the value is a protobuf
Duration ([format](https://protobuf.dev/programming-guides/json/)): seconds, up to nine decimals, then `s`.

### The rule

| Header | Body | The wait |
|---|---|---|
| Usable | Usable | **The longer.** Each says "at least this long", so only the longer keeps both |
| Usable | Missing or malformed | The header's, as before |
| Missing or malformed | Usable | The body's |
| Missing or malformed | Missing or malformed | 30 s, as before |

Then the same limits as before: at least 1 s, at most 10 minutes. A fraction is rounded up to a millisecond.
Several `RetryInfo`s: the longest. Only a 429's body is read for a wait; a 503 keeps its one quick retry.

### Live, through the gateway

A gateway on port 8099 with one Gemini target (`gemini-flash-latest`), two requests at 07:19:38 UTC:

| Request | Gemini | The caller got |
|---|---|---|
| 1 | Real 429 in 434 ms, rests 600 s (the cap) | 429, `Retry-After: 600` |
| 2 | Not called | 429, `Retry-After: 600` |

So Google named a wait of 10 minutes or more and the gateway kept to it; with no usable wait it would have
rested 30 s. The gateway doesn't log a 429's headers or body, so this run doesn't show which of the two held
the wait. On 14 Dec, read directly, it was the body.

**Google then answered sooner than it had said.** One direct call, outside the gateway, sent about 10 s after
that 429, got a 200 after 204 s. So a wait Google names can be longer than it needs to be, and the gateway now
keeps to it, up to 10 minutes. Why the first call was refused and the next one taken isn't known. This isn't a
check of Gemini answering through the gateway: R4 stays open.

### Tests

In `rate-limits`, `gemini`, `routing` and `fake-provider`. Seven of the new end-to-end tests fail on the code
before this change; header only, malformed and missing pass on both, so those behave as before.

- Header only, body only, both (each one longer), a malformed body with and without a header, neither, zero,
  a fraction, and the real 77,186 s: what the caller is told is the rest the gateway enforces.
- 25 malformed durations are ignored (negative, signed, no unit, ten decimals, exponents, spaces, past the
  format's range, other types).
- A long wait never holds a caller up: the next account answers at once. Gemini is called once, and again only
  when its wait is over.

### Limits

- The 10-minute cap stays, so a used-up daily quota still costs one refused call every 10 minutes (it was one
  every 30 s).
- A wait longer than needed keeps Gemini out of a route for up to 10 minutes when it might have answered (seen
  once, above). A route with another target still answers; one with only Gemini returns 429 for that time.
- Nobody has seen Google send both a header and a body wait; that rule is a choice, tested only on the fake.

## On `main`, after the merge

PR #32 was merged on 21 Dec at 12:22 UTC (cbb9f63). The files on `main` are identical to the reviewed
commit, 6ce2f44. CI on `main` (run 50799679864) ran the whole suite with the stores required: 649 of 649,
0 skipped, the tests above included. The numbers above were not measured again on `main`; its code is the
code they were measured on.
