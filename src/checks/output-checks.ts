/**
 * Exercise 5 (S5): the output-check pipeline. Everything a model returns for a
 * prompt goes through checkOutput before the caller sees it.
 *
 * The spec is test/output-checks.test.ts: its cases are marked `todo` until
 * they pass, then set `EXERCISE` to {} there. The prompt runner
 * (src/prompts/runner.ts) acts on the result: "repair" gets exactly one repair
 * call with the errors, "fail" and a second "repair" become an honest 502.
 *
 * The checks, cheapest first (docs/learn/06):
 * 1. Did it finish? finish_reason "length" is a cut-off answer: fail
 *    "truncated" (asking again would hit the same limit). "content_filter":
 *    fail "filtered".
 * 2. Empty? Whitespace only counts as empty: repair.
 * 3. Cheap deterministic fix (JSON only): strip a code fence, or take the
 *    outermost {…} out of surrounding prose. Report it (`cheapFix: true`), so
 *    a rise shows up per prompt version.
 * 4. Shape (JSON only): parse, then `spec.validate` (the prompt's schema).
 *    Errors: repair, with every error at once.
 * 5. Rules: deterministic checks across fields (`spec.rules`), only on output
 *    that has the right shape. Errors: repair, with each rule's message.
 * The value returned for "text" is the trimmed text; for "json", the parsed
 * value.
 *
 * Not here: looking IDs or prices up in a system of record (the caller's job,
 * Lesson 6 step 6), and sampled quality review (S7).
 *
 * PLACEHOLDER until the exercise is done: JSON.parse and nothing else. No
 * finish check, no fences, no schema, no rules, so wrong-shaped output reaches
 * the caller.
 */
import type { CheckResult, ModelOutput, OutputSpec } from "./types.ts";

export function checkOutput(output: ModelOutput, spec: OutputSpec): CheckResult {
  if (spec.format === "text") return { status: "ok", value: output.text, cheapFix: false };
  try {
    return { status: "ok", value: JSON.parse(output.text) as unknown, cheapFix: false };
  } catch {
    return { status: "repair", errors: ["the reply is not valid JSON"] };
  }
}
