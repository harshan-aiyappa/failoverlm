# ADR 0005: Prompts as locked files, output checked before the caller sees it

- **Status:** Ready to accept on Harshan's approval (14 Dec 2026). Proposed 2026-12-09 and built this
  way in S5; amended at checkpoint 2 (below). Exercise 5, the check pipeline, is in (given 11 Dec) and
  the eval has been rerun with it: invalid outputs returned 6 → 0 of 360. The explain-back moved to
  the study phase after v1 (decided 14 Dec).
- **Decides:** where prompts live and how they change, how a caller runs one, and what happens to
  a model's output before anyone acts on it. The measurements behind it are in
  [`docs/learn/06-prompts-and-output-checks.md`](../learn/06-prompts-and-output-checks.md).

## Context

Lesson 6 measured two things on mistral: a schema guarantees shape, not truth (12/12 valid, 11/12
right), and every prompt change has side effects (v2 "fixed" one ticket and broke another field).
So prompts need versions that can be compared on a fixed set before they ship, and output needs
checks that don't trust the model.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **Prompts are YAML files in `prompts/<id>/v<N>.yaml`,** reviewed like code. | Engineers are the only editors; git gives review, history and blame for free. | No editing UI. A prompt service earns its place when non-engineers own prompts. |
| 2 | **Released versions are frozen by hash** (`prompts/prompts.lock.json`). A changed released file stops the gateway; a change is a new version. `npm run prompts:lock` releases, never rewrites. | "v1" has to mean the same text in every ledger row and every comparison. | A typo fix is a new version. |
| 3 | **Which version serves is a pin in config,** with an optional canary share; a request may name an exact version (`id@N`). | Shipping and rolling back are config changes, separate from writing a version. | — |
| 4 | **One endpoint, `POST /v1/prompts/run`,** for every task type (summarise, extract, classify): prompt, route, variables in; the checked value out. It runs through the same chain as chat: failover, budgets, ledger. | One interface for callers; every reliability and money rule applies to prompt runs for free. | Not OpenAI-compatible: callers use plain HTTP, not an OpenAI client. |
| 5 | **Never streamed.** The whole output is checked before the caller sees any of it. | A check can't take back text the caller already has (Lesson 4). | Time to first token is the whole answer. |
| 6 | **The checks, cheapest first:** finished? → empty? → cheap fix (fence, prose) → schema → rules (exercise 5). Deterministic code only: the model's output is checked, never trusted to check itself. | Lesson 6: every failure seen there is caught by one of these. Determinism owns authority, models own judgement. | Rules are declared in two kinds (`requires`, `maxWords`); anything else is code in the caller. |
| 7 | **At most one repair,** sending the exact errors back; then an honest 502 (`output_check_failed`). A cut-off answer is not repaired (`output_truncated`). | Lesson 6: one repair fixed 2 of 2; loops cost tokens and rarely converge. | A second repair might sometimes have worked. |
| 8 | **System text has no variables; user text holds them, each declared and used.** A missing or unknown variable is a 400, never an empty string. | A static prefix is cacheable (Lesson 2: 73 ms instead of 7.8 s); silent empty strings are how prompts break quietly. | — |
| 9 | **Every ledger row records `prompt_id` and `prompt_version`.** | Cost, failures and quality compared per version (Lesson 5's schema had the columns waiting). | — |
| 10 | **A version is compared with the current one on a fixed, labelled test set** (`evals/`, `npm run eval:prompts`) before its pin moves: accuracy with confidence intervals, and case by case, **on every model its routes can serve it on** (amended 11 Dec 2026). | A version that moves the error elsewhere looks like a fix on a handful of examples; a version checked on one model says nothing about the model behind it in the chain. | 60 cases show direction, not proof. |

## Consequences

- The schema is JSON Schema (validated with ajv), so the same schema could later be sent to targets
  that support schema-constrained output. Declaring that as a per-target capability, like prefill,
  is not built yet: today every target gets the instruction, and the checks do the rest.
- The repair is its own chat request (`<request id>.repair`), so the ledger shows what repairs cost.
- Checking a value against a system of record (an order ID, a price) stays with the caller: the
  gateway can't know every system of record.
- Error texts can quote the model's output, so logs keep only how many errors there were.

## Checkpoint 2 (11 Dec 2026)

Decided after the walkthrough of S5 and the evaluation (Stops 12, 13 and 16), and built:

**Prompts**

1. **The lock only grows.** CI runs `npm run prompts:lock -- --grows-from <base>` on every pull
   request (against its base branch) and every push to main (against the commit before it): an
   entry may be added, never changed or removed. Decision 2 had a hole: a released
   file edited together with its lock entry loaded as released.
2. **Line endings are normalised** (CRLF to LF) before a file is hashed or parsed, so a Windows
   checkout doesn't make a released prompt look changed.
3. **A value can't close the quotes round it.** A run of three or more `"` in a variable is escaped
   before it goes into the template, and the input gets the suspicion flag `closes_delimiter`
   (ADR 0006, decision 8: a flag, never a gate).
4. **Retired versions:** config `retiredPrompts` lists `id@version`s never to serve again. Naming
   one is 410 `prompt_retired`, with the way to get the current version; it's skipped as the
   latest; pinning one, or retiring one that doesn't exist, stops startup.
5. **The canary is chosen per caller** when keys are on: the key's id and the prompt id, hashed,
   give each caller a fixed place, so one caller sees one version. Without keys it's per request.

**Output checks**

6. **A refusal is the answer.** A stream that ends cleanly with `content_filter` and no text
   returns as it is (finish `content_filter`, empty text); a route that sets
   `onRefusal: "next"` tries its next target instead.
7. **An unknown finish reason on the OpenAI dialect is an error that fails over,** as on Gemini
   (ADR 0008, decision 5). Only `stop`, `length` and `content_filter` are finishes.
8. **The registry refuses rule values that can never match:** `equals` of another type than its
   field (`"true"` on a boolean), a `oneOf` value outside the field's enum, `maxWords` on a field
   that isn't a string. Each would have turned every answer that triggers the rule into a 502.
9. **One written definition of a word** (`evals/README.md`) and shared test strings
   (`test/fixtures/words.ts`). The eval's judge and the checks stay separate code, so a bug in one
   shows against the other; exercise 5 has a to-do that counts the shared strings.
10. **The 502 keeps quoting the model's output** after a failed repair (decision 7): the caller
    needs it to see what went wrong. Logs and spans keep only a count.
11. **Checks run on the model's own text,** placeholders and all, and the caller's values are put
    back after (ADR 0006, decision 5). A restored email can no longer push a summary over its word
    limit, and the repair turn never carries a real value.

**Evaluation**

12. **Before a pin moves, the version is evaluated on every model its routes can serve it on**
    (decision 10, amended above). `npm run eval:prompts -- --route <name>` runs the route's Ollama
    models and lists the rest as not run here.
13. **The test set grew to 60:** 20 held-out tickets (t41–t60), written after every current
    version and scored apart in the report, 7 of them with synthetic personal data that the
    gateway redacts before the model sees it. About 250 tickets is the next size (a ±5-point
    interval).
14. **The judge reads the rules from the prompt file** (`requires`, `maxWords`) instead of copying
    them; it still shares no code with the checks.
15. **Scoring live traffic** is written down for v1.1, not built.
16. **t04 and t06 relabelled neutral,** a reviewed change recorded in `evals/README.md`; the
    reports were rerun on the new labels.

**Pins:** none move. `ticket-triage` v1, `ticket-summary` v1, `ticket-sentiment` v1 with v2 as a
10% canary. Sentiment v2's 9 Dec lead (+8 / −2, p = 0.11) isn't proof at 40 tickets, and none of
the versions has been run on the models behind mistral in the routes that serve them. On the 60
tickets (11 Dec, run twice, the same verdicts) the lead is gone: v2 leads on the 40 it was written
against (29 vs 23) and trails on the 20 held out (9 vs 13; p = 0.79 over all 60). Three of its
held-out misses are bare strings with the right label, which exercise 5's schema check would repair.
With exercise 5's checks (11 Dec) it did: all five bare strings were repaired, and the three with the
right label count. v2 is 41/60 against v1's 36/60 (+8 / −3, p = 0.23), 12 vs 13 held out. Still no
proof, so the pins stay.

**Exercise 5 (given 11 Dec 2026):** the five stages in the order above, with four calls the spec
left open: the cheap fix takes the outermost braces and fails closed (two objects, or a stray `}`,
end in a repair); no separate fence step; whitespace around clean JSON isn't a fix; a rule whose
condition field is missing doesn't apply, and a missing value it requires breaks it. Measured on
mistral, 60 tickets: invalid outputs returned 6 → 0 of 360; 6 repairs, all valid after one; 0
failed checks; 0 cheap fixes. One repair moved a field it wasn't asked about: t07's category was
fixed (`account` → `billing`) and its priority went `medium` → `high`, so the reply is valid and
still wrong. Checks prove a reply is well-formed, not right; that's the eval's job.
[Record](../measurements/2026-12-11-prompts-mistral-checks.md).

Still open before this is accepted: the explain-back of exercise 5.
