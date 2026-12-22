import { describe, expect, it } from "vitest";
import { parseData, readStream, splitEvents } from "@/lib/sse";

const chunk = (body: object) => JSON.stringify({ id: "x", object: "chat.completion.chunk", ...body });

describe("parseData", () => {
  it("reads text with the model that wrote it", () => {
    expect(parseData(chunk({ model: "primary", choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }] }))).toEqual([
      { type: "text", model: "primary", text: "Hello" },
    ]);
  });

  it("reads a failover note from an empty-delta chunk", () => {
    const events = parseData(
      chunk({ model: "backup", choices: [{ index: 0, delta: {}, finish_reason: null }], failover: { from: "fake/primary", to: "fake/backup", method: "prefill", reason: "upstream_stalled", seenChars: 45 } }),
    );
    expect(events).toEqual([
      { type: "failover", model: "backup", failover: { from: "fake/primary", to: "fake/backup", method: "prefill", reason: "upstream_stalled", seenChars: 45 } },
    ]);
  });

  it("reads usage, keeping the estimated flag", () => {
    expect(parseData(chunk({ choices: [], usage: { prompt_tokens: 55, completion_tokens: 120, total_tokens: 175, estimated: true } }))).toEqual([
      { type: "usage", input: 55, output: 120, estimated: true },
    ]);
  });

  it("reads an error event and its finish", () => {
    const events = parseData(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "error" }], error: { code: "no_target_available", message: "every target failed" } }));
    expect(events).toEqual([
      { type: "error", code: "no_target_available", message: "every target failed" },
      { type: "finish", reason: "error" },
    ]);
  });

  it("ends on [DONE] and ignores what isn't JSON", () => {
    expect(parseData("[DONE]")).toEqual([{ type: "done" }]);
    expect(parseData("{not json")).toEqual([]);
  });
});

describe("splitEvents", () => {
  it("returns whole events and keeps the unfinished rest", () => {
    const { payloads, rest } = splitEvents('data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c"');
    expect(payloads).toEqual(['{"a":1}', '{"b":2}']);
    expect(rest).toBe('data: {"c"');
  });

  it("drops comments (keep-alives) and accepts CRLF", () => {
    expect(splitEvents(": ping\r\n\r\ndata: x\r\n\r\n").payloads).toEqual(["x"]);
  });
});

describe("readStream", () => {
  it("reassembles events split across reads, including a character split across bytes", async () => {
    const text = `data: ${chunk({ model: "m", choices: [{ index: 0, delta: { content: "café" }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`;
    const bytes = new TextEncoder().encode(text);
    const cut = bytes.indexOf(0xc3) + 1; // inside the two bytes of "é"
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 10));
        controller.enqueue(bytes.slice(10, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readStream(body)) events.push(event);
    expect(events).toEqual([{ type: "text", model: "m", text: "café" }, { type: "done" }]);
  });
});
