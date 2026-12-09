# 04 · Mid-stream failover

The hard part of the project. Provider A has streamed part of an answer to the caller, then dies.
Three things must hold:

1. **The text stays coherent:** no repeated words, no restarted sentence, no half word.
2. **Every provider charge is recorded exactly once,** and the caller's total is their sum.
3. **The budget covers what provider B will cost** before B is called.

Detecting the death was Lesson 2: an error event, a stream that ends without its terminal
event, or the idle timer firing.

## Four strategies

| Strategy | How | What the caller sees | Extra cost | Use for |
|---|---|---|---|---|
| **Restart and reset** | B answers from scratch; the gateway sends a `reset` event and the caller clears the text | Text vanishes and is rewritten | Input again + a full answer | Structured output, tool calls, very short partials, callers that handle `reset` |
| **Hold back** | Don't stream the first N tokens or ms; a failure inside that window restarts invisibly | A slower first word | None | Routes that prefer smooth over fast |
| **Continue by prefill** | Send the partial as the start of B's own answer; B carries on from it | One unbroken answer | Input + partial | The default, where the target supports it |
| **Continue by instruction** | Ask B, in a user message, to continue the partial text | Often a visible join (measured below) | Input + partial | Targets without prefill, with join cleanup |

**Prefill support is shrinking at the frontier.** Ollama continued a partial answer in the tests
below. Anthropic documents prefill for Claude 4.5 and earlier, but Claude 4.6 and later return a
400 error for it, and OpenRouter has dropped it for those models. OpenAI's chat API doesn't offer
it. Gemini 4 resumes its *own* length-capped answers with a continuation token, which doesn't help
when a different provider takes over. So each target declares `continuation: prefill |
instruction | none`, and the chain used to *continue* an answer can differ from the chain that
*starts* it.

## Measured: what the joins look like

My Mac, 8 Dec 2026, Ollama, temperature 0, one prompt ("Explain in five sentences how a circuit
breaker protects a service that calls an unreliable API"). Provider A (mistral) was cut at 37, 60
and 85 tokens; provider B was mistral again (same model, another host) or deepseek-coder 6.7B (a
different family).

Examples, at the cut after 37 tokens (`|` marks the join):

```text
prefill, word boundary (mistral)      It monitors the | response and error patterns of the API calls.
prefill, word boundary (deepseek)     It monitors the | health of the API and prevents the service …
instruction, word boundary (mistral)  It monitors the | 2. By continuously monitoring the API's …
instruction, word boundary (deepseek) It monitors the|2. health of the API and prevents …
prefill, cut mid-word (mistral)       It monitors the API' | 2. When the API's performance is …
```

| Method | Clean joins (3 cuts × 2 models) | What went wrong |
|---|---|---|
| Prefill, word boundary | **6 / 6** | — |
| Instruction, word boundary | **0 / 6** | 4 restarted with a new list item mid-sentence; 2 only lost the space at the join |
| Instruction, sentence boundary | **0 / 6** | My sentence cutter treated the list marker "2." as a sentence end, so B started "3." right after "2." |
| Prefill, cut mid-word (one cut) | 1 / 2 | mistral abandoned the half word and started a new item |

Six joins per method is direction, not proof. It doesn't support the guesses I started with (that
B would repeat words, or open with "Sure, continuing…"): neither happened once. The real failures
were models **restarting structure** (a new list item) instead of finishing the sentence, and
**boundary whitespace**.

## Rules for the join

1. **Hold back the unfinished word.** Emit text only up to the last whitespace, about one token
   of delay. The caller never sees a half word, and the join lands on a word boundary.
2. **Prefer prefill targets for continuing.** That's 6 of 6 clean here, across two model families.
3. **Clean B's first tokens before emitting them.** Buffer B's first ~20 tokens and run cheap checks:
   - fix the space at the join;
   - drop a leading list marker when the seen text ends mid-sentence;
   - drop any words that repeat the end of the seen text (suffix–prefix overlap);
   - strip a preface ("Sure, …").

   If the join still looks broken, choose per route: show it, or send `reset`.
4. **Boundary detection must know markdown.** "2." is a list marker, not a sentence end. Open code
   fences and lists must carry over to B; prefill carries them, while an instruction prompt has to say so.
5. **Never splice structured output.** For JSON and tool calls, buffer the whole result (don't
   stream it to the caller), validate it, and *restart* on failure. A partial JSON object continued
   by another model is a different object.
6. **Size B's request.** Max output = original max − tokens already produced; B's context must fit
   the input plus the partial.
7. **Measure it.** Add a *clean-join rate* target with a join test set (cut points × model pairs,
   checked by rules plus a spot check) to `NUMBERS.md`.

## The caller's stream

The gateway's own events stay the same whichever provider is answering:

```text
event: delta     data: {"text": "It monitors the"}
event: failover  data: {"from": "openrouter/free-a", "to": "ollama/mistral", "at_token": 37, "method": "prefill"}
event: delta     data: {"text": " response and error patterns of the API calls."}
event: done      data: {"finish": "complete", "attempts": [...], "cost_usd": 0.0}
```

The text can be seamless, but the metadata is honest: the caller (and the trace) always knows a
failover happened, where, and how it was continued.

## Money: why it isn't a double charge

Prompt 1,500 tokens. A streams 120 tokens then dies; B continues with 180.

| Attempt | Input tokens | Output tokens | Usage source |
|---|---|---|---|
| A | 1,500 | 120 | Estimated from the text received (A's usage chunk never arrived) |
| B | 1,620 (prompt + A's 120) | 180 | Exact, from B's final chunk |

A's 120 tokens appear twice: once as A's output, once as B's input. Both charges are real, so the
ledger records both. "Charged twice" would be the *same* charge recorded twice, and that's what
the rules prevent:

- **One row per attempt,** keyed by attempt ID; ledger writes are idempotent (an upsert), so a
  retried write can't add a second row.
- **The caller's total is the sum of attempt rows.**
- **Estimated rows are marked,** and corrected if the provider's usage arrives later.
- **Budget:** before calling B, reserve B's worst case (input + partial + remaining max output).
  If the budget can't cover it, end the answer with `finish: truncated, reason: budget`.
- `NUMBERS.md` checks this per request ID: ledger rows against provider usage.

## What can still go wrong

- **B refuses to continue** A's text (different safety policies): treat it as a failure and move
  to the next target, or end with a `truncated` flag.
- **B contradicts A** (A promised five points; B writes six). That's a quality problem; the join
  test set catches some of it.
- **A pause at the join:** B has to read the prompt plus the partial before its first token (2.5–6 s
  locally). Send keep-alives to the caller so its own timeouts don't fire.
- **A's text is now B's input.** If A echoed injected instructions from retrieved text, B reads
  them too. Treat the partial like any other untrusted input.
- **Hidden reasoning doesn't transfer.** B reasons from scratch and may take a different line.

## Questions I should be able to answer

1. Why cut back to a word boundary instead of handing over the exact partial? What does it cost the caller?
2. A JSON extraction stream dies at token 80. Continue or restart? Why?
3. A 2,000-token prompt; A produced 300 tokens; B continues for 200. Write the ledger rows. Which
   tokens appear twice, and why isn't that a double charge?
4. The instruction-mode join came out as "It monitors the|2. health of the API". Which two cheap
   checks on B's first tokens would have fixed or flagged it?
5. Newer Claude models reject prefill. How does that change the order of the chain used for continuing?

## Exercise (mine to write)

A join cleaner (~40 lines, in `experiments/`): given the text the caller has seen and B's first
tokens, return the text to emit, or `broken` when it can't be fixed. Tests come straight from the
measured joins above: the missing space, the stray list marker after an unfinished sentence, the
"2." that isn't a sentence end, and a clean prefill join that must pass through unchanged.

**Where it lives now (9 Dec 2026):** `src/stream/join-cleaner.ts`, a pass-through stub whose header
lists the checks; the gateway already calls it at every join. The spec is
`test/join-cleaner.test.ts` (21 cases, marked `todo` until they pass: then set `EXERCISE` to `{}`).
The before is in NUMBERS.md (51/54 prefill, 15/54 instruction without the cleaner); `npm run
measure:joins` gives the after.
