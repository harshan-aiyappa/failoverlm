/**
 * Redaction before the provider, restoring at the edge. The planted values and
 * look-alikes are in test/fixtures/personal-data.ts; all of them are made up.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRedactor, luhn, verhoeff } from "../src/security/redact.ts";
import { AADHAAR, LOOK_ALIKES, PLANTED } from "./fixtures/personal-data.ts";

describe("redacting personal data", () => {
  it("finds every planted value, in each form", () => {
    for (const { kind, value } of PLANTED) {
      const redactor = createRedactor();
      const out = redactor.redact(`Hello, reach me at ${value} please.`);
      assert.ok(!out.includes(value), `${kind} "${value}" went through: ${out}`);
      assert.match(out, /^Hello, reach me at <[A-Z]+_1> please\.$/, `${kind} "${value}": ${out}`);
      assert.equal(redactor.counts()[kind as keyof ReturnType<typeof redactor.counts>], 1, `${kind} "${value}" counted as ${JSON.stringify(redactor.counts())}`);
    }
  });

  it("leaves look-alikes alone: amounts, dates, order numbers, values that fail their checksum", () => {
    for (const text of LOOK_ALIKES) {
      const redactor = createRedactor();
      assert.equal(redactor.redact(text), text);
    }
  });

  it("gives the same value the same placeholder across messages, and counts distinct values", () => {
    const redactor = createRedactor();
    const first = redactor.redact("Email priya.sharma@example.com or call +91 98765 43210.");
    const second = redactor.redact("Again: Priya.Sharma@example.com, and +919876543210, or ravi@example.com.");
    assert.equal(first, "Email <EMAIL_1> or call <PHONE_1>.");
    assert.equal(second, "Again: <EMAIL_1>, and <PHONE_1>, or <EMAIL_2>.");
    assert.deepEqual(redactor.counts(), { email: 2, card: 0, aadhaar: 0, pan: 0, phone: 1 });
  });

  it("never reuses a placeholder the sender typed themselves", () => {
    const redactor = createRedactor();
    assert.equal(redactor.redact("Old one was <EMAIL_1>, new one is new@example.com"), "Old one was <EMAIL_1>, new one is <EMAIL_2>");
    // The model repeating the typed one gets it back as typed, not as the real address.
    assert.equal(redactor.restore("Updated <EMAIL_1> to <EMAIL_2>."), "Updated <EMAIL_1> to new@example.com.");
  });

  it("restores only the placeholders it minted, and counts the rest without guessing", () => {
    const redactor = createRedactor();
    redactor.redact("Call +91 98765 43210 or write to priya.sharma@example.com");
    const back = redactor.restore("We'll call <PHONE_1>, or email <EMAIL1>, <EMAIL_7>, EMAIL_1 or < EMAIL_1 >.");
    assert.equal(back, "We'll call +91 98765 43210, or email <EMAIL1>, <EMAIL_7>, EMAIL_1 or < EMAIL_1 >.");
    assert.deepEqual(redactor.restoreCounts(), { restored: 1, unmatched: 4 });
  });

  it("restores a placeholder that arrives cut across stream chunks", () => {
    const redactor = createRedactor();
    redactor.redact("my email is priya.sharma@example.com");
    const stream = redactor.stream();
    const chunks = ["Sure, I'll write to <EMA", "IL_", "1> today. a < b", " holds, and <", "PHONE_1> is unknown."];
    const out = chunks.map((chunk) => stream.push(chunk)).join("") + stream.flush();
    assert.equal(out, "Sure, I'll write to priya.sharma@example.com today. a < b holds, and <PHONE_1> is unknown.");
  });

  it("checks card and Aadhaar numbers the way their issuers do", () => {
    assert.equal(luhn("4111111111111111"), true);
    assert.equal(luhn("4111111111111112"), false);
    assert.equal(verhoeff(AADHAAR), true);
    assert.equal(verhoeff(`${AADHAAR.slice(0, 11)}${(Number(AADHAAR[11]) + 1) % 10}`), false);
  });
});
