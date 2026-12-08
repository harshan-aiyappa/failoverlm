/**
 * The spec for exercise 1: the stream parser (src/stream/sse-parser.ts).
 *
 * The terminal-event rule: a stream ended cleanly only if it carried a
 * finish_reason, then `data: [DONE]`, and no error on the way. Anything else
 * is a failure, even after an HTTP 200.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { createStreamParser } from "../src/stream/sse-parser.ts";
import type { StreamEvent } from "../src/stream/sse-parser.ts";

const encoder = new TextEncoder();

/** Feeds a whole body to a fresh parser, cut into pieces at the given byte offsets. */
function run(body: string | Uint8Array, cuts: number[] = []): { events: StreamEvent[]; endedCleanly: boolean } {
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  const parser = createStreamParser();
  const events: StreamEvent[] = [];
  let start = 0;
  for (const cut of [...cuts, bytes.length]) {
    events.push(...parser.push(bytes.subarray(start, cut)));
    start = cut;
  }
  return { events, endedCleanly: parser.end().endedCleanly };
}

/** Cut offsets every `size` bytes. */
function every(size: number, length: number): number[] {
  const cuts: number[] = [];
  for (let at = size; at < length; at += size) cuts.push(at);
  return cuts;
}

const chunk = (fields: Record<string, unknown>) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", ...fields })}\n\n`;
const delta = (content: string, role?: string) =>
  chunk({ choices: [{ index: 0, delta: role ? { role, content } : { content }, finish_reason: null }] });
const finish = (reason = "stop") => chunk({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const DONE = "data: [DONE]\n\n";
/** OpenRouter's shape for an error after the stream has started. */
const providerError = chunk({
  error: { code: "server_error", message: "Provider disconnected unexpectedly" },
  choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
});

const fixture = await readFile(new URL("fixtures/ollama-openai-stream.sse", import.meta.url), "utf8");
const FIXTURE_EVENTS: StreamEvent[] = [
  { type: "delta", text: " Hello" },
  { type: "delta", text: " there" },
  { type: "delta", text: "!" },
  { type: "finish", reason: "stop" },
  { type: "usage", inputTokens: 10, outputTokens: 4 },
];

describe("stream parser", () => {
  describe("reading a stream", () => {
    it("reads the recorded Ollama stream: text, finish, usage, clean end", () => {
      assert.deepEqual(run(fixture), { events: FIXTURE_EVENTS, endedCleanly: true });
    });

    it("gives the same result when the bytes arrive 7 at a time", () => {
      const bytes = encoder.encode(fixture);
      assert.deepEqual(run(bytes, every(7, bytes.length)), { events: FIXTURE_EVENTS, endedCleanly: true });
    });

    it("gives the same result wherever a single cut lands", () => {
      const bytes = encoder.encode(fixture);
      for (let at = 1; at < bytes.length; at++) {
        assert.deepEqual(run(bytes, [at]), { events: FIXTURE_EVENTS, endedCleanly: true }, `cut at byte ${at}`);
      }
    });

    it("accepts \\r\\n line endings", () => {
      const crlf = encoder.encode(fixture.replaceAll("\n", "\r\n"));
      assert.deepEqual(run(crlf), { events: FIXTURE_EVENTS, endedCleanly: true });
      assert.deepEqual(run(crlf, every(3, crlf.length)), { events: FIXTURE_EVENTS, endedCleanly: true });
    });

    it("accepts data: with or without the space after the colon", () => {
      const tight = delta("Hi").replace("data: ", "data:") + finish() + "data:[DONE]\n\n";
      assert.deepEqual(run(tight), {
        events: [
          { type: "delta", text: "Hi" },
          { type: "finish", reason: "stop" },
        ],
        endedCleanly: true,
      });
    });

    it("ignores comments, including keep-alives", () => {
      const body = ": OPENROUTER PROCESSING\n\n" + delta("Hi", "assistant") + ": keep-alive\n\n" + finish() + DONE;
      assert.deepEqual(run(body), {
        events: [
          { type: "delta", text: "Hi" },
          { type: "finish", reason: "stop" },
        ],
        endedCleanly: true,
      });
    });

    it("ignores role-only and empty deltas", () => {
      const roleOnly = chunk({ choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });
      assert.deepEqual(run(roleOnly + delta("") + delta("ok") + finish() + DONE), {
        events: [
          { type: "delta", text: "ok" },
          { type: "finish", reason: "stop" },
        ],
        endedCleanly: true,
      });
    });

    it("keeps Kannada and Hindi characters whole when a cut lands inside one", () => {
      const words = ["ನಮಸ್ಕಾರ", " ಜಗತ್ತು", " नमस्ते", " दुनिया"];
      const bytes = encoder.encode(words.map((word) => delta(word)).join("") + finish() + DONE);
      const expected = { events: [...words.map((text) => ({ type: "delta", text })), { type: "finish", reason: "stop" }], endedCleanly: true };
      assert.deepEqual(run(bytes, every(1, bytes.length)), expected);
    });

    it("passes on finish reasons other than stop", () => {
      assert.deepEqual(run(delta("Hi") + finish("length") + DONE).events.at(-1), { type: "finish", reason: "length" });
    });
  });

  describe("the terminal-event rule", () => {
    it("is not clean when the stream loses its last two events (usage and [DONE])", () => {
      const blocks = fixture.split("\n\n").filter((block) => block.trim() !== "");
      const cutShort = blocks.slice(0, -2).join("\n\n") + "\n\n";
      assert.deepEqual(run(cutShort), { events: FIXTURE_EVENTS.slice(0, 4), endedCleanly: false });
    });

    it("is not clean when the body just ends: no finish_reason, no [DONE]", () => {
      assert.deepEqual(run(delta("The") + delta(" quick")), {
        events: [
          { type: "delta", text: "The" },
          { type: "delta", text: " quick" },
        ],
        endedCleanly: false,
      });
    });

    it("is not clean with [DONE] but no finish_reason", () => {
      assert.equal(run(delta("Hi") + DONE).endedCleanly, false);
    });

    it("turns an error inside the stream into an error event, not a finish, even if [DONE] follows", () => {
      assert.deepEqual(run(delta("The") + providerError + DONE), {
        events: [
          { type: "delta", text: "The" },
          { type: "error", message: "Provider disconnected unexpectedly" },
        ],
        endedCleanly: false,
      });
    });

    it("drops an event cut off part way at the end, and is not clean", () => {
      const body = delta("Hi") + finish() + 'data: {"id":"c1","obj';
      assert.deepEqual(run(body), {
        events: [
          { type: "delta", text: "Hi" },
          { type: "finish", reason: "stop" },
        ],
        endedCleanly: false,
      });
    });

    it("treats anything after [DONE] as an error, so [DONE] then a finish is not clean", () => {
      const { events, endedCleanly } = run(delta("Hi") + DONE + finish());
      assert.deepEqual(events, [
        { type: "delta", text: "Hi" },
        { type: "error", message: "data after [DONE]" },
      ]);
      assert.equal(endedCleanly, false);
    });

    it("reports data that isn't JSON as an error, and is not clean", () => {
      const { events, endedCleanly } = run(delta("Hi") + "data: {not json}\n\n" + finish() + DONE);
      assert.equal(events.filter((event) => event.type === "error").length, 1);
      assert.equal(endedCleanly, false);
    });
  });
});
