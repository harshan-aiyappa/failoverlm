/**
 * The eval judge's word count against the shared strings (test/fixtures/words.ts). The output
 * checks are held to the same strings in test/output-checks.test.ts (the output checks).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { words } from "../scripts/evals/words.ts";
import { WORD_CASES } from "./fixtures/words.ts";

describe("the eval judge's word count", () => {
  for (const { text, words: expected, why } of WORD_CASES) {
    it(`${why}: ${JSON.stringify(text)} is ${expected}`, () => {
      assert.equal(words(text), expected);
    });
  }
});
