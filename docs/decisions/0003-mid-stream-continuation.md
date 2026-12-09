# ADR 0003: Continuing a broken answer on another model

- **Status:** Proposed, 2026-12-09. Built this way in S3; to be accepted or changed at checkpoint 1
  (after S3).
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
| 1 | **Hold back the unfinished last word.** Text goes out up to the last whitespace. | A failover then always lands on a word boundary, where joins were clean. | About one token of delay on every answer, failover or not. Scripts without spaces go out after 48 held characters and may join mid-word. |
| 2 | **Each target declares `continuation: prefill \| instruction \| none`** (default instruction); prefill targets continue first, then route order; targets that failed in this request never continue. | Prefill support differs by model (Claude 4.6+ rejects it; Ollama accepts it), so it's configuration, not a guess. | A wrong `prefill` setting costs one 400 and moves on (decision 3). |
| 3 | **The same chain walk continues the answer:** rests, breakers, one retry of a transient 5xx, the shared deadline. A 400 stops a first walk but not a continuation. | One set of rules to reason about. The request was already accepted, so a 400 on a continuation means "this target can't take it". | — |
| 4 | **The opening is cleaned before it goes out:** the first 64 characters of the continuation are buffered and passed through the join cleaner (exercise 3). A join it can't fix is shown, logged and counted. | Cheap checks fix the measured failures (lost space, stray list marker, repeated words, prefaces). | Up to 64 characters of extra wait at the join. Restarting on a broken join needs a caller that can take back text; not in v1. |
| 5 | **The caller's stream stays OpenAI-compatible.** A chunk with an empty delta carries a `failover` field (`from`, `to`, `method`, `reason`, `seenChars`); later chunks name the new model; SSE keep-alive comments every 3 s while the next target starts. A single JSON reply carries `failovers`. | Any OpenAI client keeps working unchanged; a client that cares can read what happened. | A gateway-specific event stream (`event: failover`) would be clearer but breaks unmodified clients. |
| 6 | **Usage is settled per attempt** (the provider's count if it arrived, otherwise an estimate, marked). The caller's usage is the sum. | Both attempts were really charged: the first for its output, the second for the prompt plus the partial answer it read. One record per attempt is what the ledger (S4) stores, keyed so it can't be written twice. | The caller's `completion_tokens` is what was paid for, not the length of the answer. |
| 7 | **No failover when the deadline runs out or the caller leaves.** When no target can continue, the caller gets everything that arrived (the held word too), then an error chunk listing what was tried, and no `[DONE]`. | The deadline is the caller's whole wait; nobody is left to answer for a caller that's gone. | — |
| 8 | **A single JSON reply continues too**, rather than restarting. | One code path, and the time already spent isn't thrown away. | A restart would avoid any join at all for callers who don't watch the stream. Revisit with measured joins. |

Not covered here: structured output. A JSON object or tool call continued by another model is a
different object, so when task types with schemas arrive (S5), those answers must be buffered,
validated and *restarted*, never continued.

## Consequences

- Every answer pays about one token of delay for the hold-back; the overhead measurement includes it.
- The answer so far becomes the next model's input. It's treated as untrusted (it goes in as the
  assistant's own words, never as a system message), and it costs input tokens again.
- Continuing models start from scratch on reasoning: hidden reasoning doesn't transfer.
- The clean-join rate is a measured number (`npm run measure:joins`), reported with and without the
  join cleaner.
