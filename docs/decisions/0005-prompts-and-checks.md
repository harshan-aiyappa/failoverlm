# ADR 0005: Prompts as locked files, output checked before the caller sees it

- **Status:** Proposed, 2026-12-09. Built this way in S5, all but exercise 5 (the check pipeline
  is a placeholder until then); to be accepted or changed at checkpoint 2 (after S8).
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
| 10 | **A version is compared with the current one on a fixed, labelled test set** (`evals/`, `npm run eval:prompts`) before its pin moves: accuracy with confidence intervals, and case by case. | A version that moves the error elsewhere looks like a fix on a handful of examples. | 40 cases show direction, not proof. |

## Consequences

- The schema is JSON Schema (validated with ajv), so the same schema could later be sent to targets
  that support schema-constrained output. Declaring that as a per-target capability, like prefill,
  is not built yet: today every target gets the instruction, and the checks do the rest.
- The repair is its own chat request (`<request id>.repair`), so the ledger shows what repairs cost.
- Checking a value against a system of record (an order ID, a price) stays with the caller: the
  gateway can't know every system of record.
- Error texts can quote the model's output, so logs keep only how many errors there were.
