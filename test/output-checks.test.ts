/**
 * Exercise 5: the output-check pipeline in src/checks/output-checks.ts. This
 * file is the spec. Cases marked EXERCISE fail with the placeholder; when they
 * all pass, set EXERCISE to {} so the run counts them. The others already pass
 * and must keep passing.
 *
 * Fixtures from Lesson 6's runs on mistral: "true" as a string, a fenced JSON
 * block, a summary over 12 words, and the refund-means-billing rule.
 *
 * The last group holds the calls made on 11 Dec 2026 that the spec left open:
 * outermost braces, failing closed; whitespace around clean JSON isn't a fix;
 * a rule on a missing field.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkOutput } from "../src/checks/output-checks.ts";
import type { CheckResult, OutputSpec } from "../src/checks/types.ts";
import { compileSchema } from "../src/checks/schema.ts";
import { WORD_CASES } from "./fixtures/words.ts";

const EXERCISE: { todo?: string } = {};

const TRIAGE: OutputSpec = {
  format: "json",
  validate: compileSchema({
    type: "object",
    properties: {
      category: { type: "string", enum: ["billing", "bug", "account", "feature_request"] },
      priority: { type: "string", enum: ["low", "medium", "high"] },
      wants_refund: { type: "boolean" },
      summary: { type: "string" },
    },
    required: ["category", "priority", "wants_refund", "summary"],
    additionalProperties: false,
  }),
  rules: [
    {
      kind: "requires",
      when: { field: "wants_refund", equals: true },
      then: { field: "category", oneOf: ["billing"] },
      message: "wants_refund is true, so category must be billing",
    },
    { kind: "maxWords", field: "summary", max: 12, message: "summary must be at most 12 words" },
  ],
};
const SUMMARY: OutputSpec = { format: "text", rules: [{ kind: "maxWords", max: 40, message: "the summary must be at most 40 words" }] };

const GOOD = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice for the March invoice; wants the duplicate refunded." };
const json = (value: unknown) => JSON.stringify(value);
const check = (text: string, spec: OutputSpec = TRIAGE, finishReason = "stop") => checkOutput({ text, finishReason }, spec);
const errorsOf = (result: CheckResult): string[] => {
  assert.equal(result.status, "repair", `expected a repair, got ${JSON.stringify(result)}`);
  return result.status === "repair" ? result.errors : [];
};

describe("output checks", () => {
  describe("did it finish", () => {
    it("a reply cut off at max_tokens fails as truncated: a repair would hit the same limit", EXERCISE, () => {
      const result = check('{"category": "billing", "priority": "hi', TRIAGE, "length");
      assert.equal(result.status, "fail");
      assert.equal(result.status === "fail" && result.reason, "truncated");
      // Even a reply that happens to parse is cut off if the model ran out of tokens.
      assert.equal(check(json(GOOD), TRIAGE, "length").status, "fail");
      assert.equal(check("A summary that stops in the", SUMMARY, "length").status, "fail");
    });

    it("a reply the provider filtered fails as filtered", EXERCISE, () => {
      const result = check("", TRIAGE, "content_filter");
      assert.deepEqual(result.status === "fail" && result.reason, "filtered");
    });
  });

  describe("empty", () => {
    it("whitespace only is empty, for JSON and text: one repair, saying so", EXERCISE, () => {
      for (const spec of [TRIAGE, SUMMARY]) {
        const errors = errorsOf(check(" \n\t ", spec));
        assert.ok(errors.some((error) => /empty/i.test(error)), errors.join("; "));
      }
    });
  });

  describe("cheap deterministic fixes (JSON)", () => {
    it("passes a clean reply through, parsed, with no fix", () => {
      assert.deepEqual(check(json(GOOD)), { status: "ok", value: GOOD, cheapFix: false });
    });

    it("strips a code fence, and says it did", EXERCISE, () => {
      assert.deepEqual(check("```json\n" + json(GOOD) + "\n```"), { status: "ok", value: GOOD, cheapFix: true });
      assert.deepEqual(check("```\n" + json(GOOD) + "\n```"), { status: "ok", value: GOOD, cheapFix: true });
    });

    it("takes the object out of surrounding prose", EXERCISE, () => {
      assert.deepEqual(check(`Here is the JSON you asked for:\n${json(GOOD)}\nLet me know if you need anything else!`), {
        status: "ok",
        value: GOOD,
        cheapFix: true,
      });
    });

    it("a fixed reply still has to pass the schema", EXERCISE, () => {
      const errors = errorsOf(check("```json\n" + json({ ...GOOD, wants_refund: "true" }) + "\n```"));
      assert.ok(errors.some((error) => error.includes("/wants_refund")), errors.join("; "));
    });

    it("a reply that isn't JSON at all asks for a repair", () => {
      const errors = errorsOf(check("I'm sorry, I can't classify this ticket."));
      assert.ok(errors.length > 0);
    });
  });

  describe("shape", () => {
    it('"true" as a string asks for a repair that names the field (JSON mode did this twice in Lesson 6)', EXERCISE, () => {
      const errors = errorsOf(check(json({ ...GOOD, wants_refund: "true" })));
      assert.deepEqual(errors.length, 1, errors.join("; "));
      assert.match(errors[0] ?? "", /\/wants_refund/);
      assert.match(errors[0] ?? "", /boolean/);
    });

    it("reports every schema error at once: a missing key, a value outside the enum, a key that isn't allowed", EXERCISE, () => {
      const noSummary: Partial<typeof GOOD> = { ...GOOD };
      delete noSummary.summary;
      const errors = errorsOf(check(json({ ...noSummary, priority: "urgent", confidence: 0.9 })));
      assert.equal(errors.length, 3, errors.join("; "));
      assert.ok(errors.some((error) => error.includes("summary")));
      assert.ok(errors.some((error) => error.includes("/priority")));
      assert.ok(errors.some((error) => error.includes("confidence")));
    });

    it("a list where an object belongs asks for a repair", EXERCISE, () => {
      assert.ok(errorsOf(check(json([GOOD]))).length > 0);
    });
  });

  describe("rules", () => {
    it("wants_refund true with a category other than billing asks for a repair, with the rule's message", EXERCISE, () => {
      const errors = errorsOf(check(json({ ...GOOD, category: "account" })));
      assert.deepEqual(errors, ["wants_refund is true, so category must be billing"]);
    });

    it("a rule only applies when its condition holds", () => {
      const value = { ...GOOD, category: "account", wants_refund: false };
      assert.deepEqual(check(json(value)), { status: "ok", value, cheapFix: false });
    });

    it("a summary over 12 words asks for a repair; exactly 12 is fine", EXERCISE, () => {
      const twelve = "one two three four five six seven eight nine ten eleven twelve";
      assert.equal(check(json({ ...GOOD, summary: twelve })).status, "ok");
      assert.deepEqual(errorsOf(check(json({ ...GOOD, summary: `${twelve} thirteen` }))), ["summary must be at most 12 words"]);
    });

    it("lists every broken rule", EXERCISE, () => {
      const errors = errorsOf(check(json({ ...GOOD, category: "bug", summary: "word ".repeat(20).trim() })));
      assert.deepEqual(errors, ["wants_refund is true, so category must be billing", "summary must be at most 12 words"]);
    });

    it("rules wait until the shape is right: schema errors alone come back first", EXERCISE, () => {
      const errors = errorsOf(check(json({ ...GOOD, category: "account", priority: "urgent" })));
      assert.equal(errors.length, 1, errors.join("; "));
      assert.match(errors[0] ?? "", /\/priority/);
    });
  });

  describe("text output", () => {
    it("is never parsed as JSON", () => {
      const result = check("{not json, just text that starts with a brace", SUMMARY);
      assert.equal(result.status, "ok");
    });

    it("comes back trimmed", EXERCISE, () => {
      assert.deepEqual(check("  Charged twice; wants a refund.  \n", SUMMARY), { status: "ok", value: "Charged twice; wants a refund.", cheapFix: false });
    });

    it("over its word limit asks for a repair, with the rule's message", EXERCISE, () => {
      assert.deepEqual(errorsOf(check("word ".repeat(41), SUMMARY)), ["the summary must be at most 40 words"]);
      assert.equal(check("word ".repeat(40), SUMMARY).status, "ok");
    });
  });

  describe("what a word is (the definition in evals/README.md)", () => {
    it("counts the shared strings in test/fixtures/words.ts as the eval's judge does", EXERCISE, () => {
      const atMost = (max: number): OutputSpec => ({ format: "text", rules: [{ kind: "maxWords", max, message: `at most ${max} words` }] });
      for (const { text, words, why } of WORD_CASES.filter((example) => example.words > 0)) {
        assert.equal(check(text, atMost(words)).status, "ok", `${why}: ${JSON.stringify(text)} is ${words} words`);
        if (words > 1) assert.deepEqual(errorsOf(check(text, atMost(words - 1))), [`at most ${words - 1} words`], `${why}: ${JSON.stringify(text)} is over ${words - 1}`);
      }
    });
  });

  describe("decided 11 Dec 2026, beyond the spec", () => {
    it("two objects in the prose: the fix doesn't choose between them, so it's a repair", () => {
      const errors = errorsOf(check(`Example: ${json({ ...GOOD, category: "bug", wants_refund: false })}\nAnswer: ${json(GOOD)}`));
      assert.equal(errors.length, 1, errors.join("; "));
      assert.match(errors[0] ?? "", /first "\{" to its last "\}"/);
    });

    it('a stray "}" in the prose after the object is a repair too (the price of failing closed)', () => {
      assert.equal(check(`${json(GOOD)}\nHope that helps :}`).status, "repair");
    });

    it("a fence tagged JSON, or followed by prose, comes off with the braces", () => {
      for (const text of ["```JSON\n" + json(GOOD) + "\n```", "```json\n" + json(GOOD) + "\n```\nThe ticket asks for a refund."]) {
        assert.deepEqual(check(text), { status: "ok", value: GOOD, cheapFix: true }, text);
      }
    });

    it("a { inside a string value doesn't throw the fix off", () => {
      const value = { ...GOOD, summary: "Checkout fails with {code: 42}; wants a refund." };
      assert.deepEqual(check(`Here you go: ${json(value)}`), { status: "ok", value, cheapFix: true });
    });

    it("whitespace around clean JSON is not a cheap fix: it parses as it is", () => {
      assert.deepEqual(check(`  \n${json(GOOD)}\n\n`), { status: "ok", value: GOOD, cheapFix: false });
    });

    it("a list, a bare string or null parses, so the schema answers it, never the fix", () => {
      const bare: OutputSpec = { format: "json", validate: compileSchema({ type: "object", properties: { sentiment: { type: "string" } }, required: ["sentiment"], additionalProperties: false }), rules: [] };
      assert.deepEqual(errorsOf(check('"negative"', bare)), ['the reply must be object, got the string "negative"']);
      assert.deepEqual(errorsOf(check("null", bare)), ["the reply must be object, got null"]);
      assert.deepEqual(errorsOf(check(json([{ sentiment: "negative" }]), bare)), ["the reply must be object, got a list"]);
    });

    it("no braces at all says so", () => {
      assert.deepEqual(errorsOf(check("I'm sorry, I can't classify this ticket.")), ["the reply is not JSON: it holds no {…} object"]);
    });

    describe("a rule on a field the reply doesn't have (optional fields only: the registry ties rules to schema fields)", () => {
      const OPTIONAL: OutputSpec = {
        format: "json",
        validate: compileSchema({
          type: "object",
          properties: { wants_refund: { type: "boolean" }, category: { type: "string" }, note: { type: "string" } },
          additionalProperties: false,
        }),
        rules: [
          { kind: "requires", when: { field: "wants_refund", equals: true }, then: { field: "category", oneOf: ["billing"] }, message: "refund means billing" },
          { kind: "maxWords", field: "note", max: 3, message: "note: at most 3 words" },
        ],
      };

      it("a missing condition field: the rule doesn't apply", () => {
        assert.equal(check(json({ category: "bug" }), OPTIONAL).status, "ok");
      });

      it("the condition holds and the required field is missing: broken", () => {
        assert.deepEqual(errorsOf(check(json({ wants_refund: true }), OPTIONAL)), ["refund means billing"]);
      });

      it("maxWords on a missing field: nothing to count, so it passes", () => {
        assert.equal(check(json({ wants_refund: false }), OPTIONAL).status, "ok");
        assert.deepEqual(errorsOf(check(json({ note: "one two three four" }), OPTIONAL)), ["note: at most 3 words"]);
      });
    });

    it("never throws, whatever comes in", () => {
      for (const text of ["{".repeat(100_000), "}".repeat(100_000) + "{", "[".repeat(100_000), "\u0000{\"a\":1}", "x".repeat(1_000_000)]) {
        for (const finishReason of ["stop", "length", "content_filter", "something_else"]) {
          for (const spec of [TRIAGE, SUMMARY]) assert.doesNotThrow(() => check(text, spec, finishReason));
        }
      }
    });
  });
});
