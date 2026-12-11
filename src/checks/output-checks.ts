/**
 * Exercise 5 (S5): the output-check pipeline. Everything a model returns for a
 * prompt goes through checkOutput before the caller sees it.
 *
 * The spec is test/output-checks.test.ts. The prompt runner
 * (src/prompts/runner.ts) acts on the result: "repair" gets exactly one repair
 * call with the errors, "fail" and a second "repair" become an honest 502.
 * Pure: no I/O, no clock, no model. It returns a verdict for any string and
 * never throws (a throw would be a 500 instead of a 502 with a reason).
 *
 * The checks, cheapest first (docs/learn/06):
 * 1. Did it finish? finish_reason "length" is a cut-off answer: fail
 *    "truncated", even if it parses (asking again would hit the same limit).
 *    "content_filter": fail "filtered" (asking a model that just refused costs
 *    a call and most likely gets another refusal).
 * 2. Empty? Whitespace only counts as empty: repair, saying so.
 * 3. JSON only: parse the reply as it is. Only if that fails, the cheap fix:
 *    the outermost {…}, from the first "{" to the last "}". One object in a
 *    code fence or in prose comes out this way; two objects, or a stray "}"
 *    in the prose, don't parse, and end in a repair. A fix may make a reply
 *    parse, never choose between two answers. Reported (`cheapFix: true`), so
 *    a rise shows up per prompt version. Whitespace around clean JSON isn't a
 *    fix (it parses as it is), and a list, a string or null parse too, so the
 *    schema deals with them, not the fix.
 * 4. Shape (JSON only): `spec.validate`, the prompt's schema. Every error at
 *    once, as written for the model (src/checks/schema.ts): there's one repair,
 *    so it has to fix them all.
 * 5. Rules (`spec.rules`), only on output with the right shape, so a rule can
 *    rely on the types the schema promised. Every broken rule's message, in
 *    the order the prompt declares them.
 *    - requires: applies only when its condition field is present and equal;
 *      then the required field must be present and one of `oneOf` (a missing
 *      value isn't one of them).
 *    - maxWords: the words in `field`, or in the whole reply for text output.
 *      A missing field has nothing to count, so it passes.
 * The value returned for "text" is the trimmed text; for "json", the parsed
 * value.
 *
 * Decided 11 Dec 2026, beyond the spec: outermost braces, failing closed; no
 * separate fence step (the braces cover fences, and the registry only allows
 * object schemas); whitespace around clean JSON isn't a fix; a missing
 * condition field means a rule doesn't apply.
 *
 * Not here: looking IDs or prices up in a system of record (the caller's job,
 * Lesson 6 step 6), and sampled quality review (v1.1).
 */
import type { CheckResult, ModelOutput, OutputSpec, Rule } from "./types.ts";

export function checkOutput(output: ModelOutput, spec: OutputSpec): CheckResult {
  // 1. Did it finish? The provider's own signal beats anything the text looks like.
  if (output.finishReason === "length") return { status: "fail", reason: "truncated", errors: ["the reply was cut off at max_tokens"] };
  if (output.finishReason === "content_filter") return { status: "fail", reason: "filtered", errors: ["the provider filtered the reply"] };

  // 2. Empty? trim() and \s agree on what whitespace is, so this matches the word count below.
  const text = output.text.trim();
  if (text === "") return { status: "repair", errors: ["the reply is empty"] };

  if (spec.format === "text") return verdict(text, spec.rules, false);

  // 3. Parse as it is, then the cheap fix.
  const parsed = parseJson(text);
  if (!parsed.ok) return { status: "repair", errors: [parsed.error] };

  // 4. Shape. The validator comes from the registry; a throw from it (a pathological reply) is still a verdict.
  let schemaErrors: string[];
  try {
    schemaErrors = spec.validate?.(parsed.value) ?? [];
  } catch {
    schemaErrors = ["the reply could not be checked against its schema"];
  }
  if (schemaErrors.length > 0) return { status: "repair", errors: schemaErrors };

  // 5. Rules, now that the shape is right.
  return verdict(parsed.value, spec.rules, parsed.fixed);
}

function verdict(value: unknown, rules: readonly Rule[], cheapFix: boolean): CheckResult {
  const broken = rules.filter((rule) => breaks(value, rule)).map((rule) => rule.message);
  return broken.length > 0 ? { status: "repair", errors: broken } : { status: "ok", value, cheapFix };
}

type Parsed = { ok: true; value: unknown; fixed: boolean } | { ok: false; error: string };

function parseJson(text: string): Parsed {
  const asIs = tryParse(text);
  if (asIs.ok) return { ok: true, value: asIs.value, fixed: false };

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return { ok: false, error: "the reply is not JSON: it holds no {…} object" };
  const inner = tryParse(text.slice(start, end + 1));
  if (inner.ok) return { ok: true, value: inner.value, fixed: true };
  return { ok: false, error: 'the reply is not valid JSON, and the text from its first "{" to its last "}" is not one JSON object either' };
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function breaks(value: unknown, rule: Rule): boolean {
  switch (rule.kind) {
    case "requires": {
      const condition = fieldOf(value, rule.when.field);
      if (!condition.present || condition.value !== rule.when.equals) return false;
      const required = fieldOf(value, rule.then.field);
      return !required.present || !rule.then.oneOf.some((allowed) => allowed === required.value);
    }
    case "maxWords": {
      const target = rule.field === undefined ? { present: true as const, value } : fieldOf(value, rule.field);
      // Only text has words; the schema is what makes a field a string.
      return target.present && typeof target.value === "string" && countWords(target.value) > rule.max;
    }
  }
}

/** A key of the reply's own (never one inherited, like "constructor"), and whether it's there at all. */
function fieldOf(value: unknown, field: string): { present: false } | { present: true; value: unknown } {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.hasOwn(value, field)) return { present: false };
  return { present: true, value: (value as Record<string, unknown>)[field] };
}

/**
 * A word is a run of characters between whitespace, as JavaScript's \s defines it (evals/README.md).
 * Written apart from the eval judge's counter (scripts/evals/words.ts) on purpose: both are held to
 * test/fixtures/words.ts, so a bug in one shows up against the other.
 */
function countWords(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}
