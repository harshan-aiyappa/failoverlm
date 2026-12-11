# 06 · Prompts and output checks

Two halves of one idea: what goes **into** the model is versioned like code, and what comes **out**
is checked like untrusted input before anyone acts on it.

## Measured: extracting JSON from support tickets

My Mac, 8 Dec 2026, local mistral 7B, temperature 0. Twelve synthetic helpdesk tickets, each with
a known answer for `category`, `priority` and `wants_refund`.

**Three ways to ask for JSON** (same prompt):

| Method | Parses as-is | Schema + rules valid | After one repair | All 3 fields right | Avg time |
|---|---|---|---|---|---|
| Instruction only ("reply with only a JSON object") | 12/12 | 12/12 | 12/12 | 11/12 | 2.6 s |
| JSON mode (`format: "json"`) | 12/12 | **10/12** | 12/12 | 11/12 | 1.9 s |
| Schema-constrained (`format: <JSON schema>`) | 12/12 | 12/12 | 12/12 | 11/12 | 1.9 s |

- **JSON mode guarantees syntax, not types.** Twice it returned `"wants_refund": "true"` (a
  string). One repair attempt, sending the validator's exact error back, fixed both.
- **A schema guarantees shape, not truth.** All three methods made the same mistake on the same
  ticket. The output was valid and wrong.
- The failure I expected from instruction-only prompts (code fences, chatty prefaces) didn't
  happen with this model. Other models do it; the cheap fix below stays.

**Four versions of the prompt** (schema-constrained):

| Version | Change | All 3 fields right |
|---|---|---|
| v1 | Priority rules written in the prompt | **11/12** |
| v2 | A clearer rule for the ticket v1 got wrong | 11/12: priority still wrong, and the **category broke** instead |
| v3 | The model reports facts (`can_use_product`, `charged_wrong_amount`); code computes priority | 8/12: the model said a dark-mode request meant it *couldn't use the product* |
| v3b | Same, but the boolean names the problem (`product_unusable`) | 10/12: the original error fixed, two other facts wrong |

What that says:

1. **Every prompt change has side effects.** v2 fixed nothing and moved the error to another
   field. Without a fixed test set compared version against version, v2 would have shipped as "the fix".
2. **Name booleans so that `true` is the rare problem.** `can_use_product` (true is normal) did far
   worse than `product_unusable` (true means trouble).
3. **Facts + code isn't automatically more accurate** (10/12 against 11/12 here). What it buys is
   different: the policy (what counts as high priority) lives in tested code and can change without
   touching the prompt, and every wrong answer points to one wrong fact you can inspect.
4. **Twelve cases is a demonstration.** One ticket is 8% of the score. Decisions need 50–100+
   cases per task.
5. **The test labels are a judgement too.** The ticket every version "got wrong" (cancel and
   refund an unused month) is ambiguous under v1's rules. The test set is a versioned artifact with an owner.
6. **The deterministic code needs tests.** My first v3b run scored 3/12 because my edit inverted
   the priority rule in code. The code that holds authority is only trustworthy if it's tested.

## The prompt registry

Prompts are files in the repo, reviewed and versioned like code:

```yaml
# prompts/ticket-triage/v1.yaml
id: ticket-triage
version: 1
owner: harshan
params: { temperature: 0, max_tokens: 150 }
output_schema: schemas/ticket-triage-v1.json
system: |
  You classify customer support tickets. Rules: ...
user: |
  Ticket: """{{ticket_text}}"""
  Reply with only a JSON object with keys category, priority, wants_refund, summary.
variables: [ticket_text]
changelog: First version.
```

- **Immutable once released.** A change is a new file (`v2.yaml`), never an edit. Routes pin
  `ticket-triage@1`; a canary sends 10% to `@2`; rollback is repointing.
- **Every ledger row records `prompt_id` and `prompt_version`** (Lesson 5), so cost, failures and
  quality can be compared per version.
- **A version ships only after it is compared with the current one on the test set.** That's the
  `NUMBERS.md` item "a prompt with two versions whose behaviour can be compared side by side".
- **Static text first, variables last,** so providers can cache the shared prefix (Lesson 2: a
  repeated 1,662-token prefix took 73 ms instead of 7.8 s).
- **Variables are declared.** A missing variable is an error, not an empty string. User text goes
  inside a delimited block (Lesson 7 covers injection).
- **Files in git, not a database,** while engineers are the only editors. A prompt service with an
  editing UI earns its place when non-engineers own prompts.

## The output checks

In order, cheapest first:

1. **Did it finish?** Terminal event and finish reason (Lesson 2). `length` → truncated.
2. **Empty?** Whitespace only counts as empty.
3. **Cheap deterministic fix:** take the outermost `{…}` (first `{` to last `}`), which also covers code
   fences; if that doesn't parse, repair. Counted, so a rise shows up. (Decided 11 Dec 2026, exercise 5:
   a fix may make a reply parse, never choose between two answers.)
4. **Shape:** parse, then validate against the schema (types, enums, required keys, no extras).
5. **Rules:** deterministic checks across fields. Example: `wants_refund: true` requires
   `category: billing`. That rule flags the v2 and v3b mistakes above.
6. **System of record:** any ID, price, date or name that exists elsewhere is looked up, never taken
   from the model. The model may *propose* an order ID; the database confirms it.
7. **One repair attempt:** send the validator's exact errors back (2 of 2 fixed above). Then the
   next model in the chain, or an honest error. One attempt, because repair loops cost tokens and
   rarely converge.
8. **Sampled quality review,** asynchronous and never blocking in v1 (Lesson 8).

Structured outputs are **never streamed to the caller** (Lesson 4): they're buffered, checked,
then returned.

**Schema-constrained output is a declared capability per target,** like prefill. Hosted APIs
offer it for some models, not all. Where it's missing, steps 3–7 do the work.

**Watch per prompt version and model:** cheap-fix rate, repair rate, repair success, invalid
after repair, and accuracy on the test set. Regressions show up here first.

## Questions I should be able to answer

1. Schema-constrained output was 12/12 valid and 11/12 right. What does a schema guarantee, and what doesn't it?
2. v2 "fixed" a rule and broke a different field. What process catches that before release?
3. Why did `can_use_product` do so much worse than `product_unusable`?
4. A ticket comes back `("account", "low", wants_refund: true)`. Which deterministic rule flags it, and what happens next?
5. Why are prompts immutable files referenced as `id@version` instead of rows you edit?

## Exercise (mine to write)

The output-check pipeline as one function: `(raw text, schema, rules) → ok(value) | repair(errors) | fail`.
Fixtures come from today's runs: `"true"` as a string, a fenced JSON block, a summary over 12 words,
and the refund-means-billing rule. Each check has its own test.

**Where it lives (given 11 Dec 2026, yours once explained back):** `src/checks/output-checks.ts`,
the five stages with the four calls made that day; the types are in `src/checks/types.ts` and the
schema validator in `src/checks/schema.ts`. The prompt runner calls it and does the one repair. The
spec is `test/output-checks.test.ts`: the 20 spec cases (16 were `todo` under the placeholder) and
11 tests for the calls the spec left open. Stop 13 (`node scripts/walkthrough/stop13.ts`) runs it
through the gateway. The before and after: `npm run eval:prompts`, the "invalid output returned"
column.
