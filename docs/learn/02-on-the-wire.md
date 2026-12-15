# 02 · A model call on the wire

Tokens, streams, finish reasons, errors and latency: the raw material every part of the gateway
works on. Numbers marked *measured* come from my Mac (Ollama 0.40.21, mistral 7B, 8 Dec 2026);
the rest comes from provider documentation.

## Tokens and what a call costs

Models read and bill in tokens, not characters. Each model family has its own tokenizer, so the
same text gives a different count on each provider.

*Measured* (mistral, after removing ~4 tokens of chat wrapping that every prompt carries):

| Same greeting | Characters | Tokens |
|---|---|---|
| English: "Good morning, how are you today?" | 32 | ~8 |
| Hindi: "सुप्रभात, आज आप कैसे हैं?" | 25 | ~25 |
| Kannada: "ಶುಭೋದಯ, ಇಂದು ನೀವು ಹೇಗಿದ್ದೀರಿ?" | 29 | ~45 |

On this tokenizer, Indian-language text costs 3–6× English for the same meaning. Budgets and
timeouts sized on English traffic break on it.

**Cost** = input tokens × input price + output tokens × output price. Output usually costs several
times input. Reasoning tokens bill as output even though the caller never sees them. Providers
that offer prompt caching bill a repeated prompt prefix cheaper.

Worked example, with example prices of $0.50 per million input tokens and $2.00 per million output:

```text
helpdesk answer = 1,500 input (system prompt + retrieved docs + question) + 300 output
                = 1,500 × 0.50 / 1M  +  300 × 2.00 / 1M
                = $0.00075 + $0.00060 = $0.00135
100,000 a day   ≈ $135 a day
```

**The budget problem.** Output size is unknown until the end. So: reserve the worst case before
the call (input cost + `max_tokens` × output price), settle with real usage after, release the rest.

**The price of failover.** Provider A dies after 120 tokens; B continues for 180. A bills 1,500 in
+ 120 out. B bills ~1,620 in (the prompt plus what was already said) + 180 out. The input is paid
twice. On a 10,000-token RAG prompt, one mid-stream failover nearly doubles that request's cost,
so a slow but working stream shouldn't be dropped lightly. "Never charged twice" means every
attempt is recorded once at its true cost, not that failover is free.

**Where usage arrives:**

| Dialect | Usage is in |
|---|---|
| OpenAI-style stream | A final chunk with `choices: []` and `usage`, only if `stream_options.include_usage` is true |
| Anthropic | Input in `message_start`; output (running total) in `message_delta` |
| Ollama native | The last line (`"done": true`): `prompt_eval_count`, `eval_count` |

If the stream breaks before that, there is no usage. Estimate it from the text received and mark
the cost record `estimated`.

## Streaming on the wire

*Measured* capture from Ollama's OpenAI-compatible endpoint (fields trimmed):

```text
data: {"choices":[{"delta":{"role":"assistant","content":" Hello"},"finish_reason":null}]}

data: {"choices":[{"delta":{"content":" there"},"finish_reason":null}]}

data: {"choices":[{"delta":{"content":"!"},"finish_reason":null}]}

data: {"choices":[{"delta":{},"finish_reason":"stop"}]}

data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}

data: [DONE]
```

Rules a stream parser has to follow:

1. **An event ends at a blank line** (`\n\n`, or `\r\n\r\n`). One network read can hold half an
   event or three. Buffer and split; never parse a read as it arrives.
2. **Lines starting with `:` are comments.** OpenRouter sends `: OPENROUTER PROCESSING` as a
   keep-alive during long waits. `JSON.parse` on it throws.
3. **`data: [DONE]` is a sentinel,** not JSON.
4. **The usage chunk has an empty `choices` array.** Code that reads `choices[0].delta` crashes on it.
5. **The HTTP status is sent before the first token.** A 200 says nothing about how the stream
   ends. Later failures arrive inside the stream as an event with an `error` object (OpenRouter's
   docs show "Provider disconnected mid-stream", code 502). Check every event.
6. **Dialects differ.** Anthropic uses named events (`event: content_block_delta`, …) plus `ping`
   and `error` events. Ollama's native API isn't SSE at all: one JSON object per line (NDJSON),
   ending with `"done": true`.

**Rule: a stream succeeded only if its terminal event arrived with a finish reason.** My first
capture of the NDJSON stream was cut short by a pipe that closed early. Every line in it was
valid JSON; the only sign was the missing `"done": true` line. A stream that just stops looks
exactly like a short answer.

## Finish reasons

| Gateway value | OpenAI-style | Anthropic | Ollama | What the gateway does |
|---|---|---|---|---|
| `complete` | `stop` | `end_turn`, `stop_sequence` | `stop` | Run output checks, return |
| `truncated` | `length` | `max_tokens` | `length` | Return with a flag. No failover: another model hits the same cap |
| `tool_call` | `tool_calls` | `tool_use` | tool calls in the message | Return to the caller |
| `refused` | `content_filter` | `refusal` | — | No automatic failover. Sending a refused request to a laxer model is a policy decision made in config, not by retry logic |
| *(missing)* | stream ends without one | no `message_stop` | no `"done": true` | Failure: continue on the next provider |

*Measured:* a run capped at 40 tokens stopped mid-sentence with `length`, and the text still read
like an ordinary answer.

## Errors and rate limits

| Signal | Usually means | Retry same provider? | Fail over? | Counts toward the breaker? |
|---|---|---|---|---|
| 400 invalid request | Caller or adapter bug | No | No | No |
| 400 context too long | Prompt too big for this model | No | Yes, to a bigger-context model | No |
| 401 / 403 | Our key or config | No | Yes, and alert | No |
| 404 model not found | Retired or misnamed model | No | Yes, and alert | No |
| 429 rate limited | Over *our* limit | Only if `Retry-After` fits the deadline | Yes | No: cool that key down instead |
| 500 / 502 / 503 / 529 | Provider trouble | Once, backoff with jitter, before the first token only | Yes | Yes |
| No first token in time | Slow or dead | No | Yes | Yes |
| Error or silence after tokens | Mid-stream failure | No: it would repeat text | Continue on the next | Yes |
| 200 with empty or invalid output | Looks fine, isn't | No | Yes (output check) | As a quality failure |

**Retry only before the first token.** Once the caller has seen text, a retry duplicates it.
That's why a mid-stream failure needs *continue*, not *retry*.

Limits come per minute (requests and tokens) and per day. Response headers say where you stand:
`retry-after`, `x-ratelimit-remaining-*` (OpenAI-style), `anthropic-ratelimit-*`.

**OpenRouter free tier** (their docs, Dec 2026): 20 requests a minute and 50 a day (1,000 a day
after buying at least $10 of credits). That limit is shared by *all* free models on the account. Two
consequences:

- Failing over from one free model to another doesn't escape *that* 429. But OpenRouter sends the same
  status when the company serving one model is out of capacity, and then the next model can still
  answer: the body tells them apart
  ([measured, 15 Dec](../measurements/2026-12-15-rate-limits.md)). Either way the chain needs a
  different provider at the end (Ollama).
- 50 requests a day can't run fault tests. So the first thing to build is a **fake provider**: a
  local server that streams, stalls, errors, sends keep-alives, drops the terminal event or
  returns 429 on command. Tests run against it at no cost; OpenRouter and Ollama are for a small
  number of real checks.

(Corrected 15 Dec 2026: this said every free-model 429 is the shared limit, and that failed attempts count
toward the daily cap. OpenRouter's documentation, read that day, doesn't say whether they do.)

## Latency: slow or dead?

Time to first token (TTFT) = network + queue + model load (cold start) + prefill, which grows
with input tokens. After the first token, decoding runs at a steady rate.

*Measured* on my Mac (mistral 7B, 40-token cap):

| Run | First token | Gap between tokens (p50 / max) | Total |
|---|---|---|---|
| Cold: model not loaded | 3,031 ms | 45 / 48 ms | 4.8 s |
| Warm, 8-token prompt | 59 ms | 45 / 47 ms | 1.8 s |
| Warm, 1,662-token prompt, first time | 7,815 ms | 46 / 48 ms | 8.9 s |
| Same 1,662-token prompt again | 73 ms | 47 / 49 ms | 1.2 s |

What the numbers say:

1. **A cold start is 50× slower than warm.** Local models and scale-to-zero hosts both do this.
2. **Prefill made a healthy model look dead.** At ~210 input tokens a second, the long prompt
   waited 7.8 s for its first token. A fixed 5-second first-token timeout would have failed over a
   working model. The first-token limit has to grow with input size, per model:
   `base + input_tokens / prefill_rate`.
3. **A repeated prefix is nearly free.** The same long prompt again took 73 ms, because the
   model reused its cached prefix.
4. **Decoding is steady.** Every run: 45–49 ms between tokens (~22 tokens a second). Silence
   *after* the first token is therefore a strong sign of a dead stream. The worst local gap was
   49 ms; the proposed 8-second stall limit is 160× that. Cloud gaps are noisier, so measure p99.9
   per provider before fixing the number.
5. **No bytes doesn't mean dead, and bytes don't mean alive.** Ollama sent its HTTP headers only
   with the first token, so during prefill there was no signal at all. OpenRouter sends keep-alive
   comments during long waits; they prove the connection, not progress. Timers count tokens, not bytes.

Three timers per attempt: **first token** (scaled by input size), **idle between tokens** (from
measured gaps) and a **total deadline** (the caller's).

- **Dead → fail over now:** refused or reset connection, 5xx, an error event, a stream that ended
  without its terminal event, the idle timer firing.
- **Slow → choose:** wait (cheapest); hedge (start a second provider after the p95 first-token
  time, keep whichever answers first, cancel the other, at the cost of extra input on hedged
  requests); or fail over.
- **Always cancel the abandoned attempt** (close the connection), or you keep paying for tokens
  nobody reads. Whether each provider stops generating on close is checked in the fault tests,
  not assumed.

## What this means for the design

- **Provider adapters** turn every dialect into one shape: text deltas, our finish values, our
  error classes, and a usage record (exact or estimated).
- **The fake provider comes first.** Every failure in `NUMBERS.md` is injected through it.
- **ADR 0001:** TypeScript and Python can both do this. What decides it is cancellation (abort a
  stream from a timer), async iteration over bytes, and a timer per read. LiteLLM would normalise
  chunks for us; continuing a broken stream is ours to build either way.

## Try it

```bash
# Raw SSE from the OpenAI-compatible endpoint
curl -N localhost:11434/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"mistral","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"Name three rivers."}]}'

# Raw NDJSON from Ollama's own API
curl -N localhost:11434/api/chat \
  -d '{"model":"mistral","stream":true,"messages":[{"role":"user","content":"Name three rivers."}]}'
```

Press Ctrl-C halfway through one and look at the last line: that's a dead stream seen from inside.

## Exercise (mine to write)

A stream parser, in the language I lean towards for ADR 0001 (~40 lines, in `experiments/`, not here yet):

- Input: byte chunks with arbitrary boundaries. Output: `delta(text)`, `finish(reason)`,
  `usage(in, out)`, `error(message)`, and at the end `endedCleanly: true | false`.
- Handles: events split across chunks, `\r\n`, `:` comments, `[DONE]`, `choices: []`, error objects.
- Test: a saved stream fed whole and fed 7 bytes at a time must give identical results; the same
  stream with its last two events cut off must end with `endedCleanly: false`.

## Questions I should be able to answer

1. A 10,000-token RAG prompt: provider A dies after 200 output tokens; provider B continues for
   300 more. How many input and output tokens did the request cost in total, and what does that
   say about when to fail over?
2. A stream ends with no finish reason and no `[DONE]`, but every chunk was valid JSON. Success or
   failure? What does the parser need to track to know?
3. The chain is OpenRouter free model X → OpenRouter free model Y. X returns 429. Does failing
   over to Y help? What should come after X instead?
4. Using the measured table: why is a fixed 5-second first-token timeout wrong for the local
   model, and how would you set it instead?
