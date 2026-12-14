/**
 * Redaction before the provider, restoring at the edge. The planted values and
 * look-alikes are in test/fixtures/personal-data.ts; all of them are made up.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRedactor, foldForMatching, luhn, verhoeff } from "../src/security/redact.ts";
import { AADHAAR, DISGUISED, fullWidth, LOOK_ALIKES, PLANTED } from "./fixtures/personal-data.ts";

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

  it("finds personal data in disguise, replaces exactly what was typed, and restores it unchanged (exercise 6)", () => {
    for (const { kind, how, value } of DISGUISED) {
      const redactor = createRedactor();
      const text = `Hello, reach me at ${value} please.`;
      const out = redactor.redact(text);
      assert.match(out, /^Hello, reach me at <[A-Z]+_1> please\.$/, `${kind}, ${how}: ${JSON.stringify(out)}`);
      assert.equal(redactor.counts()[kind as keyof ReturnType<typeof redactor.counts>], 1, `${kind}, ${how}: counted as ${JSON.stringify(redactor.counts())}`);
      assert.equal(redactor.restore(out), text, `${kind}, ${how}: restored`);
    }
  });

  it("gives an address one placeholder however it's written", () => {
    const redactor = createRedactor();
    const out = redactor.redact(`Mail priya.sharma@example.com, ${fullWidth("priya.sharma@example.com")} or priya dot sharma at example dot com.`);
    assert.equal(out, "Mail <EMAIL_1>, <EMAIL_1> or <EMAIL_1>.");
    assert.equal(redactor.counts().email, 1);
  });

  it("folds text the way the detectors see it: full-width to ASCII, invisible characters gone", () => {
    assert.equal(foldForMatching(`${fullWidth("4111")}\u200b1111\u202e`), "41111111");
    assert.equal(foldForMatching("plain text"), "plain text");
  });

  it("stays linear on long unbroken text: 200,000 characters in well under a second", () => {
    // Unbounded, the email pattern retried the whole run from every position: about 4 s for 80,000 letters.
    for (const text of ["a".repeat(200_000), "1".repeat(200_000), "a.".repeat(100_000), fullWidth("4".repeat(200_000)), "क".repeat(200_000), "a dot ".repeat(33_333)]) {
      const started = performance.now();
      createRedactor().redact(text);
      const ms = performance.now() - started;
      assert.ok(ms < 500, `${JSON.stringify(text.slice(0, 6))}…: ${ms.toFixed(0)} ms`);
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
