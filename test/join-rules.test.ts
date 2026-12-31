/**
 * The judge behind the clean-join number (scripts/joins/join-rules.ts). A judge
 * that's wrong makes the number wrong, so it's checked against the joins
 * measured in design note 4, good and bad.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinProblems } from "../scripts/joins/join-rules.ts";

describe("join rules", () => {
  it("passes the clean prefill joins measured in design note 4", () => {
    assert.deepEqual(joinProblems("It monitors the", " response and error patterns of the API calls."), []);
    assert.deepEqual(joinProblems("It monitors the", " health of the API and prevents the service"), []);
    assert.deepEqual(joinProblems("It trips after five failures.", " Then it waits."), []);
    assert.deepEqual(joinProblems("Here are the steps:", "\n\n1. Count the failures."), []);
    assert.deepEqual(joinProblems("It monitors the API", "'s health."), []);
  });

  it("flags the broken instruction joins measured in design note 4", () => {
    assert.deepEqual(joinProblems("It monitors the", " 2. By continuously monitoring the API's"), ["marker", "restart"]);
    assert.deepEqual(joinProblems("It monitors the", "2. health of the API"), ["space", "marker"]);
    assert.deepEqual(joinProblems("1. Count the failures.\n2.", " 3. Open the circuit."), ["marker"]);
  });

  it("flags a lost space, a double space, a repeated word, a preface and an empty continuation", () => {
    assert.deepEqual(joinProblems("It monitors the", "health of the API"), ["space"]);
    assert.deepEqual(joinProblems("It monitors the", "  health"), ["space"]);
    assert.deepEqual(joinProblems("It monitors the", " the health"), ["repeat"]);
    assert.deepEqual(joinProblems("It monitors the", "Sure, here is the rest: health"), ["space", "preface", "restart"]);
    assert.deepEqual(joinProblems("It monitors the", "   "), ["empty"]);
  });

  it("doesn't call an acronym, 'I' or a name already in the context a restart", () => {
    assert.deepEqual(joinProblems("It monitors the", " API calls."), []);
    assert.deepEqual(joinProblems("Then", " I check."), []);
    assert.deepEqual(joinProblems("Farmers in", " India depend on it.", "Why the monsoon matters to farmers in India."), []);
    assert.deepEqual(joinProblems("Farmers in", " Kerala depend on it.", "Why the monsoon matters."), ["restart"]);
  });
});
