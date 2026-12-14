# ADR 0003: Continuing a broken answer on another model

- **Status:** Ready to accept on Harshan's approval (14 Dec 2026). Proposed 2026-12-09 and built this
  way in S3. Checkpoint 1 (2026-12-10) changed decisions 1, 4 and 8 and added 9 (marked below).
  Exercise 3, the join cleaner, is in and measured (10 Dec): clean joins by prefill 51 → 52 of 54, by
  instruction 15 → 43 of 54. From 14 Dec a record is accepted on built, tested and measured evidence
  plus approval; the explain-back moved to the study phase after v1.
- **Decides:** what the gateway does when an answer breaks after text has reached the caller, what
  the caller sees, and how the attempts are counted. The options and the measured joins behind them
  are in [`docs/learn/04-mid-stream-failover.md`](../learn/04-mid-stream-failover.md).

## Context

Before the first token, a failure is invisible: the chain tries the next target (S2). After it, the
caller already holds part of the answer. Restarting means the caller must throw text away; carrying
on means another model must pick up mid-sentence. Lesson 4 measured both on this machine: prefill at
a word boundary joined cleanly 6 of 6 times, continuing by instruction 0 of 6 (a restarted list item,
a lost space), and prefill mid-word 1 of 2.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **Hold back the unfinished last word** when another target on the route could continue the answer, and in every single JSON reply. Text goes out up to the last whitespace. *Checkpoint 1: it was every answer.* | A failover then always lands on a word boundary, where joins were clean. On a route where nobody could continue, holding back buys nothing. | One or two token gaps before the first visible word on routes that can continue (Stop 6: +96 ms p50 on local mistral). It's logged as its own number, `firstVisibleMs`, next to `ttftMs`. Scripts without spaces go out after 48 held characters and may join mid-word. |
| 2 | **Each target declares `continuation: prefill \| instruction \| none`** (default instruction); prefill targets continue first, then route order; targets that failed in this request never continue. | Prefill support differs by model (Claude 4.6+ rejects it; Ollama accepts it), so it's configuration, not a guess. | A wrong `prefill` setting costs one 400 and moves on (decision 3). |
| 3 | **The same chain walk continues the answer:** rests, breakers, one retry of a transient 5xx, the shared deadline. A 400 stops a first walk but not a continuation. | One set of rules to reason about. The request was already accepted, so a 400 on a continuation means "this target can't take it". | — |
| 4 | **The opening is cleaned before it goes out:** the join cleaner (exercise 3) sees the continuation's opening as it grows and decides as soon as more text can't change its answer, at the latest at 64 characters. A join it can't fix is shown, logged and counted. *Checkpoint 1: it was a fixed 64-character buffer.* | Cheap checks fix the measured failures (lost space, stray list marker, repeated words, prefaces). The fixed buffer added about 0.6 s at a failover on the fake and 0.8 s on warm mistral, and bought nothing while the cleaner is a pass-through. | A wait only while the cleaner can't decide yet. Restarting on a broken join needs a caller that can take back text; not in v1. |
| 5 | **The caller's stream stays OpenAI-compatible.** A chunk with an empty delta carries a `failover` field (`from`, `to`, `method`, `reason`, `seenChars`); later chunks name the new model; SSE keep-alive comments every 3 s while the next target starts. A single JSON reply carries `failovers`. | Any OpenAI client keeps working unchanged; a client that cares can read what happened. | A gateway-specific event stream (`event: failover`) would be clearer but breaks unmodified clients. |
| 6 | **Usage is settled per attempt** (the provider's count if it arrived, otherwise an estimate, marked). The caller's usage is the sum. | Both attempts were really charged: the first for its output, the second for the prompt plus the partial answer it read. One record per attempt is what the ledger (S4) stores, keyed so it can't be written twice. | The caller's `completion_tokens` is what was paid for, not the length of the answer. |
| 7 | **No failover when the deadline runs out or the caller leaves.** When no target can continue, the caller gets everything that arrived (the held word too), then an error chunk listing what was tried, and no `[DONE]`. | The deadline is the caller's whole wait; nobody is left to answer for a caller that's gone. | — |
| 8 | **A single JSON reply continues too**, rather than restarting, **except an answer with an output schema (a prompt run), which is thrown away and restarted on the next target.** *Checkpoint 1: prompt runs were continued.* | One code path, and the time already spent isn't thrown away. A schema answer continued by another model is a different object: continued from `{"category":`, mistral gave 0 of 4 schema-valid answers against 4 of 4 asked directly (Stop 7). | A restart would avoid any join at all for callers who don't watch the stream. Revisit with measured joins. |
| 9 | **The error chunk that ends a broken stream names the cause** with the code a 502 or 504 would carry (`upstream_error_event`, `upstream_stalled`, `upstream_connection_lost`, `upstream_ended_early`, `deadline_exceeded`). *Checkpoint 1: it was always `upstream_error`.* | One code per cause, whether the caller streams or not. | — |

Structured output: a JSON object continued by another model is a different object. Since checkpoint
1, a prompt run (the only request with an output schema in v1) is restarted, never continued
(decision 8); nobody saw the broken attempt. Tool calls are still not covered.

Also settled at checkpoint 1: the stall-detection target is "the provider's token-gap limit + ≤ 50 ms"
(it said "≤ 8 s", which only restated the default limit; see NUMBERS.md).

## Consequences

- Streamed answers on routes that can continue pay one or two token gaps before the first visible
  word for the hold-back. The gateway logs `firstVisibleMs` beside `ttftMs` (the provider's first
  token), and the overhead harness times the first visible character, not a bare space.
- The answer so far becomes the next model's input. It's treated as untrusted (it goes in as the
  assistant's own words, never as a system message), and it costs input tokens again.
- Continuing models start from scratch on reasoning: hidden reasoning doesn't transfer.
- The clean-join rate is a measured number (`npm run measure:joins`), reported with and without the
  join cleaner.
