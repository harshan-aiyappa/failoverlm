/**
 * The spec for the stream parser: the stream parser (src/stream/sse-parser.ts).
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

    it("reads the recorded OpenRouter stream: 65 thinking chunks (no text), the repeated finish read twice, usage", async () => {
      const recorded = await readFile(new URL("fixtures/openrouter-nemotron-stream.sse", import.meta.url), "utf8");
      // Checkpoint 2: thinking is a sign of life for the timers, so it's an event now; its text is never kept.
      assert.deepEqual(run(recorded), {
        events: [
          ...Array<StreamEvent>(65).fill({ type: "thinking" }),
          { type: "delta", text: "Hello" },
          { type: "delta", text: " there!" },
          { type: "finish", reason: "stop" },
          { type: "finish", reason: "stop" },
          { type: "usage", inputTokens: 23, outputTokens: 160, reasoningTokens: 155 },
        ],
        endedCleanly: true,
      });
    });

    it("reads each spelling of a thinking chunk, and a chunk with both thinking and text as both (checkpoint 2)", () => {
      const thinking = (fields: Record<string, unknown>) => chunk({ choices: [{ index: 0, delta: { content: "", ...fields }, finish_reason: null }] });
      const body =
        thinking({ reasoning: "Let me see" }) +
        thinking({ reasoning_content: "hmm" }) +
        thinking({ reasoning_details: [{ type: "reasoning.text", text: "x" }] }) +
        thinking({ reasoning: "" }) +
        thinking({ reasoning_details: [] }) +
        chunk({ choices: [{ index: 0, delta: { reasoning: "done", content: "Hi" }, finish_reason: null }] }) +
        finish() +
        DONE;
      assert.deepEqual(run(body).events, [
        { type: "thinking" },
        { type: "thinking" },
        { type: "thinking" },
        { type: "thinking" },
        { type: "delta", text: "Hi" },
        { type: "finish", reason: "stop" },
      ]);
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

    it("passes on the finish reasons it knows: stop, length, content_filter", () => {
      assert.deepEqual(run(delta("Hi") + finish("length") + DONE).events.at(-1), { type: "finish", reason: "length" });
      assert.deepEqual(run(finish("content_filter") + DONE), { events: [{ type: "finish", reason: "content_filter" }], endedCleanly: true });
    });

    it("treats a finish reason it doesn't know as an error that fails over, as the Gemini dialect does (checkpoint 2)", () => {
      for (const reason of ["tool_calls", "end_turn", "function_call", "MALFORMED"]) {
        assert.deepEqual(run(delta("Hi") + finish(reason) + DONE), {
          events: [
            { type: "delta", text: "Hi" },
            { type: "error", message: `the answer ended with ${reason}` },
          ],
          endedCleanly: false,
        }, reason);
      }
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

    it("reports JSON that isn't an object (null, a number, an array) as an error instead of throwing", () => {
      for (const data of ["null", "5", '"text"', "[1,2]"]) {
        const { events, endedCleanly } = run(delta("Hi") + `data: ${data}\n\n` + finish() + DONE);
        assert.deepEqual(events, [
          { type: "delta", text: "Hi" },
          { type: "error", message: "event data is not a JSON object" },
          { type: "finish", reason: "stop" },
        ], data);
        assert.equal(endedCleanly, false, data);
      }
    });
  });

  describe("usage it can't trust", () => {
    // Found in the checkpoint 1 walkthrough: usage typed as numbers but never checked reached the client
    // as "02" and -3.5, marked exact, and with budgets on, the settle threw and no ledger row was written.
    const usage = (fields: Record<string, unknown>) => chunk({ choices: [], usage: fields });

    it("drops usage whose counts aren't whole numbers, 0 or more, so the gateway estimates instead", () => {
      const bad: Record<string, unknown>[] = [
        { prompt_tokens: null, completion_tokens: null, total_tokens: null },
        { prompt_tokens: "9", completion_tokens: "2", total_tokens: "11" },
        { prompt_tokens: -5, completion_tokens: 2, total_tokens: -3 },
        { prompt_tokens: 9.5, completion_tokens: 2, total_tokens: 11.5 },
        { prompt_tokens: 9, completion_tokens: 1.5, total_tokens: 10.5 },
        { total_tokens: 11 },
        { prompt_tokens: 9 },
        { prompt_tokens: 2 ** 53, completion_tokens: 2, total_tokens: 2 ** 53 + 2 },
      ];
      for (const fields of bad) {
        const { events, endedCleanly } = run(delta("Hi") + finish() + usage(fields) + DONE);
        assert.deepEqual(events, [
          { type: "delta", text: "Hi" },
          { type: "finish", reason: "stop" },
        ], JSON.stringify(fields));
        // A bad count isn't a broken stream: the answer arrived whole, only its bill is estimated.
        assert.equal(endedCleanly, true, JSON.stringify(fields));
      }
      assert.deepEqual(run(delta("Hi") + finish() + chunk({ choices: [], usage: null }) + DONE).events.length, 2);
    });

    it("drops a reasoning count it can't trust, but keeps the usage (checkpoint 2)", () => {
      const base = { prompt_tokens: 9, completion_tokens: 20, total_tokens: 29 };
      for (const reasoning of [null, "5", -1, 2.5, 21]) {
        assert.deepEqual(
          run(finish() + usage({ ...base, completion_tokens_details: { reasoning_tokens: reasoning } }) + DONE).events.at(-1),
          { type: "usage", inputTokens: 9, outputTokens: 20 },
          JSON.stringify(reasoning),
        );
      }
      assert.deepEqual(run(finish() + usage({ ...base, completion_tokens_details: { reasoning_tokens: 20 } }) + DONE).events.at(-1), {
        type: "usage",
        inputTokens: 9,
        outputTokens: 20,
        reasoningTokens: 20,
      });
    });

    it("keeps counts of 0", () => {
      assert.deepEqual(run(finish() + usage({ prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 }) + DONE).events.at(-1), {
        type: "usage",
        inputTokens: 7,
        outputTokens: 0,
      });
    });
  });
});
