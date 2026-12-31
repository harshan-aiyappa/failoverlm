/**
 * The difficulty eval set (v1.1, slice D0) and the code that scores answers on
 * it without a judge.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gsm8kAnswer, readAnswer, sameNumber } from "../scripts/evals/answers.ts";
import { loadDifficultySet } from "../scripts/evals/difficulty-items.ts";
import { helpdeskTasks } from "../scripts/evals/helpdesk-tasks.ts";

const root = new URL("..", import.meta.url);

describe("reading an exact answer", () => {
  it("takes the first number on the last Answer line, ignoring currency, commas and bold", () => {
    assert.deepEqual(readAnswer("5000 × 0.9 = 4500\n4500 × 1.18 = 5310\n**Answer:** ₹5,110"), { value: 5110, followedFormat: true });
    assert.deepEqual(readAnswer("Answer: 12\nchecking...\nAnswer: 1037.50 rupees"), { value: 1037.5, followedFormat: true });
    assert.deepEqual(readAnswer("answer: -150"), { value: -150, followedFormat: true });
  });

  it("falls back to the last number when the format wasn't kept, and says so", () => {
    assert.deepEqual(readAnswer("So the total is 2,480 rupees."), { value: 2480, followedFormat: false });
    assert.deepEqual(readAnswer("Answer: none\nIt comes to 7."), { value: 7, followedFormat: false });
    assert.deepEqual(readAnswer("I can't tell."), { value: undefined, followedFormat: false });
  });

  it("compares to two decimal places", () => {
    assert.ok(sameNumber(1037.5, 1037.5));
    assert.ok(sameNumber(10000.001, 10000));
    assert.ok(!sameNumber(1037, 1037.5));
    assert.ok(!sameNumber(undefined, 0));
  });

  it("reads GSM8K's reference answers", () => {
    assert.equal(gsm8kAnswer("She makes 9 * 2 = $<<9*2=18>>18 every day.\n#### 18"), 18);
    assert.equal(gsm8kAnswer("…\n#### 1,000"), 1000);
    assert.throws(() => gsm8kAnswer("no marker here"));
  });
});

describe("the helpdesk tasks", () => {
  it("are 40: five easy and five hard in each of four topics, with unique ids", () => {
    assert.equal(helpdeskTasks.length, 40);
    assert.equal(new Set(helpdeskTasks.map((task) => task.id)).size, 40);
    for (const topic of ["billing", "plans", "refunds", "shipping"]) {
      for (const level of ["easy", "hard"]) assert.equal(helpdeskTasks.filter((task) => task.topic === topic && task.level === level).length, 5, `${topic}/${level}`);
    }
  });

  it("have the answers a careful person gets by hand (spot checks of the hard ones)", () => {
    const answer = (id: string) => helpdeskTasks.find((task) => task.id === id)?.answer;
    assert.equal(answer("h-billing-h2"), 5110); // 5,000 − 10% = 4,500; + 18% = 5,310; − 200
    assert.equal(answer("h-billing-h3"), 698); // 4 users × 349 × 15 of 30 days
    assert.equal(answer("h-plans-h5"), 1103); // (2 × 349 + 5 × 120) × 0.85 = 1,103.3
    assert.equal(answer("h-refunds-h1"), 2000); // 3 to 20 March is day 18: the 50% band
    assert.equal(answer("h-refunds-h2"), 6500); // 7 unused whole months × 1,000 − 500
    assert.equal(answer("h-shipping-h4"), 1037.5); // 977.50 after the coupon is under 999: + 60
  });
});

describe("evals/difficulty.jsonl", async () => {
  const items = await loadDifficultySet(fileURLToPath(new URL("evals/difficulty.jsonl", root)));
  const tickets = (await readFile(new URL("evals/tickets.jsonl", root), "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { id: string; split: string });

  it("has 200 items with unique ids: 60 tickets, 100 GSM8K problems, 40 helpdesk tasks", () => {
    assert.equal(items.length, 200);
    assert.equal(new Set(items.map((item) => item.id)).size, 200);
    assert.equal(items.filter((item) => item.kind === "ticket").length, 60);
    assert.equal(items.filter((item) => item.kind === "maths" && item.source.startsWith("gsm8k-test:")).length, 100);
    assert.equal(items.filter((item) => item.kind === "maths" && item.source === "synthetic").length, 40);
  });

  it("names only tickets that exist, in the split they have there", () => {
    const byId = new Map(tickets.map((ticket) => [ticket.id, ticket.split]));
    for (const item of items.filter((candidate) => candidate.kind === "ticket")) assert.equal(byId.get(item.id), item.split, item.id);
  });

  it("carries each helpdesk task's computed answer, and splits them 10 easy and 10 hard each way", () => {
    for (const task of helpdeskTasks) {
      const item = items.find((candidate) => candidate.id === task.id);
      assert.ok(item?.kind === "maths" && item.answer === task.answer && item.text === task.text, task.id);
    }
    for (const split of ["dev", "held_out"]) {
      for (const level of ["easy", "hard"]) {
        assert.equal(items.filter((item) => item.kind === "maths" && item.split === split && item.level === level).length, 10, `${split}/${level}`);
      }
    }
  });

  it("has a numeric answer for every maths item and splits GSM8K 50 and 50", () => {
    const maths = items.filter((item) => item.kind === "maths");
    for (const item of maths) assert.ok(Number.isFinite(item.answer) && item.text.length > 20, item.id);
    const gsm = maths.filter((item) => item.source.startsWith("gsm8k-test:"));
    assert.equal(gsm.filter((item) => item.split === "dev").length, 50);
  });
});
