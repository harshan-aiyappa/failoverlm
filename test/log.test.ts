/**
 * The JSON logger: one line per event, the time and the event name first, then the fields. The time and
 * the name are the logger's own. A field named `event` once replaced the name, so every failed settle was
 * logged as "settle" and a search for settle_failed found nothing (FAILURES.md).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jsonLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";

function capture() {
  const lines: string[] = [];
  return { lines, log: jsonLogger((line) => lines.push(line)) };
}

describe("jsonLogger", () => {
  it("writes one JSON line: the time, the event name, then the fields", () => {
    const { lines, log } = capture();
    log("budget_denied", { tenant: "acme", holdMicros: 619, skipped: undefined });
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(Object.keys(entry), ["ts", "event", "tenant", "holdMicros"]);
    assert.equal(entry.event, "budget_denied");
    assert.ok(Number.isFinite(Date.parse(String(entry.ts))));
  });

  it("keeps its own event name and time when a field has the same name", () => {
    const { lines, log } = capture();
    // The type refuses both keys (below); a spread of a wider object could still carry them.
    log("settle_failed", { event: "settle", ts: "yesterday", tenant: "acme" } as unknown as LogFields);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(Object.keys(entry), ["ts", "event", "tenant"]);
    assert.equal(entry.event, "settle_failed");
    assert.notEqual(entry.ts, "yesterday");
  });

  it("refuses a field named event or ts at compile time", () => {
    const { lines, log } = capture();
    // @ts-expect-error: `event` belongs to the logger
    log("x", { event: "y" });
    // @ts-expect-error: `ts` belongs to the logger
    log("x", { ts: "y" });
    assert.equal(lines.length, 2);
  });
});
