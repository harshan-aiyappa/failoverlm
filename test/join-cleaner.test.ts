/**
 * Spec for exercise 3, the join cleaner (src/stream/join-cleaner.ts).
 *
 * The cases come from the joins measured in docs/learn/04-mid-stream-failover.md:
 * prefill joins that were already clean, the lost space, the stray list marker
 * after an unfinished sentence, and the "2." that isn't a sentence end.
 *
 * The last group is the checkpoint 1 rule (ADR 0003): the gateway asks again as
 * the opening grows, and the cleaner says "wait" only while more text could
 * change its answer.
 *
 * While the exercise is open these run as `todo`: failures are reported but
 * don't fail the suite. When the cleaner is written, set EXERCISE to {}.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanJoin } from "../src/stream/join-cleaner.ts";

const EXERCISE: { todo?: string } = { todo: "exercise 3: write cleanJoin in src/stream/join-cleaner.ts" };

const clean = (seen: string, next: string, text: string) => assert.deepEqual(cleanJoin(seen, next), { ok: true, text });
const broken = (seen: string, next: string, text: string) =>
  assert.deepEqual(cleanJoin(seen, next), { ok: false, reason: "restarted_sentence", text });

describe("join cleaner: clean joins pass through unchanged", EXERCISE, () => {
  it("a prefill join that already reads well (measured: 6 of 6 like this)", () => {
    clean("It monitors the", " response and error patterns of the API calls.", " response and error patterns of the API calls.");
  });
  it("a continuation after a full sentence", () => {
    clean("It trips after five failures.", " Then it waits.", " Then it waits.");
  });
  it("punctuation joins without a space", () => {
    clean("It monitors the API", ", then it waits.", ", then it waits.");
    clean("It monitors the API", "'s health.", "'s health.");
  });
  it("line breaks are kept", () => {
    clean("Here are the steps:", "\n\n1. Count the failures.", "\n\n1. Count the failures.");
  });
  it("an acronym or the word I after an unfinished sentence is not a restart", () => {
    clean("It monitors the", " API calls.", " API calls.");
    clean("Then", " I check the logs.", " I check the logs.");
  });
  it("an empty opening stays empty", () => {
    clean("It monitors the", "", "");
  });
});

describe("join cleaner: whitespace at the join", EXERCISE, () => {
  it("adds the missing space between two words (measured: instruction joins lost it)", () => {
    clean("It monitors the", "health of the API.", " health of the API.");
  });
  it("adds it before a number too", () => {
    clean("It waits", "30 seconds.", " 30 seconds.");
  });
  it("collapses extra spaces to one", () => {
    clean("It monitors the", "   response.", " response.");
  });
});

describe("join cleaner: stray list markers", EXERCISE, () => {
  it("drops a list marker that opens mid-sentence, and fixes the space (measured: deepseek)", () => {
    clean("It monitors the", "2. health of the API and prevents", " health of the API and prevents");
  });
  it("drops a bullet on a new line when the sentence isn't finished", () => {
    clean("It monitors the", "\n- health checks and error rates", " health checks and error rates");
  });
  it("keeps a list marker that starts a new line after a finished sentence", () => {
    clean("Steps:\n1. Count the failures.", "\n2. Open the circuit.", "\n2. Open the circuit.");
  });
  it('treats "2." at the end of seen as a list marker, not a sentence end (measured: the "3." after "2.")', () => {
    clean("1. Count the failures.\n2.", " 3. Open the circuit.", " Open the circuit.");
  });
});

describe("join cleaner: repeated words", EXERCISE, () => {
  it("drops an opening that repeats the end of seen", () => {
    clean("It monitors the health", " the health of the API.", " of the API.");
  });
  it("returns nothing when the whole opening is a repeat", () => {
    clean("It monitors the health", " the health", "");
  });
});

describe("join cleaner: prefaces", EXERCISE, () => {
  it('strips "Sure, here\'s the rest:"', () => {
    clean("It monitors the", "Sure, here's the rest: response and error patterns.", " response and error patterns.");
  });
  it('strips "Continuing:"', () => {
    clean("It monitors the", "Continuing: response and error patterns.", " response and error patterns.");
  });
});

describe("join cleaner: joins it can't fix", EXERCISE, () => {
  it("flags a sentence restarted mid-sentence (measured: mistral after a dropped marker)", () => {
    broken("It monitors the", " 2. By continuously monitoring the API's", " By continuously monitoring the API's");
  });
  it("flags a capitalised restart without a marker", () => {
    broken("It monitors the", " When the API's performance drops", " When the API's performance drops");
  });
  it("a capital after a finished sentence is not a restart", () => {
    clean("It trips.", " When it trips, it waits.", " When it trips, it waits.");
  });
  it('a capital right after a list marker is not a restart', () => {
    clean("1. Count the failures.\n2.", " Open the circuit.", " Open the circuit.");
  });
});

describe("join cleaner: deciding early (checkpoint 1: text flows as soon as the cleaner can decide)", EXERCISE, () => {
  it("waits while the opening could still be a preface", () => {
    assert.deepEqual(cleanJoin("It monitors the", "Sure, here", false), { wait: true });
  });
  it("waits while the opening could still repeat the end of seen", () => {
    assert.deepEqual(cleanJoin("It monitors the health", " the", false), { wait: true });
  });
  it("decides before 64 characters once more text can't change the answer", () => {
    assert.deepEqual(cleanJoin("It monitors the", " response and error patterns", false), { ok: true, text: " response and error patterns" });
  });
  it("never waits when the opening is complete", () => {
    assert.ok(!("wait" in cleanJoin("It monitors the", "Sure, here", true)));
    assert.ok(!("wait" in cleanJoin("It monitors the health", " the", true)));
  });
});
