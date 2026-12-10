/**
 * End to end: a client → the gateway → the fake provider, over real HTTP.
 * Each way a call can go, success and every failure the fake can stage.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import type { ChatHandler } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

describe("gateway, end to end against the fake provider", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  let closedPort: number;
  const log = memoryLogger();
  // A fresh handler per test: breakers and rate-limit rests must not leak from one test into the next.
  let chat: ChatHandler;

  before(async () => {
    fake = await startFakeProvider();
    // A port with nothing listening, for the unreachable-provider case.
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    closedPort = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    const config = parseConfig(
      {
        providers: {
          fake: { baseUrl: fake.baseUrl },
          gone: { baseUrl: `http://127.0.0.1:${closedPort}/v1` },
        },
        routes: {
          test: { targets: [{ provider: "fake", model: "fake-model" }] },
          unreachable: { targets: [{ provider: "gone", model: "any" }] },
        },
      },
      {},
    );
    gateway = createGatewayServer({ config, log, chat: (context) => chat(context) });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  });
  beforeEach(() => {
    chat = createChatHandler({ env: {} });
  });
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  const PROMPT = "Tell me something about foxes.";
  const ask = (extra: Record<string, unknown> = {}, model = "test") =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: PROMPT }], ...extra }),
    });
  const streamed = async (extra: Record<string, unknown> = {}) => {
    const res = await ask({ stream: true, ...extra });
    return { res, events: parseSse(await res.text()) };
  };
  /** The one "chat" trace line the handler writes per request. */
  const traceLine = () => {
    const lines = log.entries.filter((entry) => entry.event === "chat");
    assert.equal(lines.length, 1, "one chat trace line per request");
    return (lines[0] as (typeof lines)[number]).fields;
  };
  const errorOf = async (res: Response) => ((await res.json()) as { error: Record<string, unknown> }).error;

  describe("success", () => {
    it("streams the answer through, ending with finish, usage and [DONE]", async () => {
      const { res, events } = await streamed({ stream_options: { include_usage: true } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
      assert.equal(textOf(events), DEFAULT_TEXT);
      assert.deepEqual(streamContractProblems(events), []);
      const chunks = chunksOf(events);
      assert.ok(chunks.every((chunk) => chunk.model === "fake-model"), "model is the target that answered");
      const usage = chunks.at(-1)?.usage as Record<string, unknown>;
      assert.equal(usage.completion_tokens, 10);
      assert.equal(usage.estimated, undefined, "the provider's own counts, not an estimate");
    });

    it("leaves the usage chunk out unless the client asked for it", async () => {
      const { events } = await streamed();
      assert.deepEqual(streamContractProblems(events), []);
      assert.ok(chunksOf(events).every((chunk) => chunk.usage === undefined));
    });

    it("answers a non-streaming request with one JSON reply, but still streams upstream", async () => {
      const res = await ask();
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.object, "chat.completion");
      const choice = (body.choices as Record<string, unknown>[])[0] as Record<string, unknown>;
      assert.deepEqual(choice.message, { role: "assistant", content: DEFAULT_TEXT });
      assert.equal(choice.finish_reason, "stop");
      assert.equal((body.usage as Record<string, unknown>).completion_tokens, 10);

      const upstream = fake.requests[0];
      assert.equal(upstream?.stream, true);
      assert.deepEqual(upstream?.body.stream_options, { include_usage: true });
      assert.equal(upstream?.model, "fake-model", "the route name is swapped for the target's model");
    });

    it("estimates usage, and says so, when the provider sends none", async () => {
      fake.script("fake-model", { omitUsage: true });
      const { events } = await streamed({ stream_options: { include_usage: true } });
      const usage = chunksOf(events).at(-1)?.usage as Record<string, unknown>;
      assert.equal(usage.estimated, true);
      assert.equal(traceLine().usageEstimated, true);
    });

    it("passes on other finish reasons", async () => {
      fake.script("fake-model", { finishReason: "length" });
      const { events } = await streamed();
      const reasons = chunksOf(events).map((chunk) => (chunk.choices as Record<string, unknown>[])[0]?.finish_reason);
      assert.equal(reasons.at(-1), "length");
    });

    it("keeps Kannada and Hindi text whole across the whole path", async () => {
      const text = "ನಮಸ್ಕಾರ ಜಗತ್ತು नमस्ते दुनिया";
      fake.script("fake-model", { text });
      const { events } = await streamed();
      assert.equal(textOf(events), text);
    });

    it("logs one trace line with timings and token counts, and no prompt or answer text", async () => {
      fake.script("fake-model", { firstTokenDelayMs: 30 });
      await streamed();
      const trace = traceLine();
      assert.equal(trace.outcome, "ok");
      assert.equal(trace.route, "test");
      assert.equal(trace.provider, "fake");
      assert.ok(typeof trace.ttftMs === "number" && trace.ttftMs >= 25, `ttftMs ${String(trace.ttftMs)}`);
      assert.ok(typeof trace.totalMs === "number" && trace.totalMs >= trace.ttftMs);
      assert.equal(trace.outputTokens, 10);
      const everything = JSON.stringify(log.entries);
      assert.ok(!everything.includes("foxes"), "the prompt stays out of the logs");
      assert.ok(!everything.includes("lazy dog"), "the answer stays out of the logs");
    });
  });

  describe("failures before the first token: a plain HTTP error", () => {
    it("passes on a rate limit as 429 with Retry-After", async () => {
      fake.script("fake-model", { status: 429, retryAfterSeconds: 7 });
      const res = await ask({ stream: true });
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), "7");
      assert.equal((await errorOf(res)).code, "upstream_rate_limited");
      assert.equal(traceLine().outcome, "upstream_rate_limited");
    });

    it("turns a provider error status into 502 once its one retry fails too", async () => {
      fake.script("fake-model", { status: 500 }, { status: 500 });
      const res = await ask({ stream: true });
      assert.equal(res.status, 502);
      const error = await errorOf(res);
      assert.equal(error.code, "upstream_status");
      assert.equal(error.message, "no target could answer: fake/fake-model HTTP 500; fake/fake-model HTTP 500 (retry)");
      assert.equal(traceLine().upstreamStatus, 500);
      assert.equal(traceLine().attempts, 2);
    });

    it("gives 502 when the provider can't be reached", async () => {
      const res = await ask({ stream: true }, "unreachable");
      assert.equal(res.status, 502);
      assert.equal((await errorOf(res)).code, "upstream_unreachable");
    });

    it("gives 502, not a 200 stream, when the stream breaks before any text", async () => {
      fake.script("fake-model", { failAfterTokens: 0, failMode: "end-early" });
      const res = await ask({ stream: true });
      assert.equal(res.status, 502);
      assert.equal((await errorOf(res)).code, "upstream_ended_early");
    });
  });

  describe("failures part way through: an error chunk and no [DONE]", () => {
    const cases = [
      { failMode: "error-event", outcome: "upstream_error_event" },
      { failMode: "end-early", outcome: "upstream_ended_early" },
      { failMode: "reset", outcome: "upstream_connection_lost" },
    ] as const;
    for (const { failMode, outcome } of cases) {
      it(`${failMode}: the client keeps the text so far and can tell the answer is broken`, async () => {
        fake.script("fake-model", { failAfterTokens: 3, failMode, tokenDelayMs: 20 });
        const { res, events } = await streamed();
        assert.equal(res.status, 200);
        const text = textOf(events);
        if (failMode === "reset") {
          // A TCP reset throws away bytes that arrived but weren't read yet, so the
          // last token sent before it can be lost. S3 must continue from what the
          // gateway actually received, not from what the provider sent.
          assert.ok(text.startsWith("The quick") && "The quick brown".startsWith(text), `got "${text}"`);
        } else {
          assert.equal(text, "The quick brown");
        }
        const last = chunksOf(events).at(-1) as Record<string, unknown>;
        assert.equal((last.error as Record<string, unknown>).code, outcome, "the same code a 502 would carry");
        assert.ok(streamContractProblems(events).includes("the stream does not end with data: [DONE]"));
        assert.equal(traceLine().outcome, outcome);
      });
    }

    it("never sends a finish chunk before it knows the stream ended cleanly", async () => {
      fake.script("fake-model", { failAfterTokens: 10, failMode: "end-early" });
      const { events } = await streamed();
      const reasons = chunksOf(events).map((chunk) => (chunk.choices as Record<string, unknown>[])[0]?.finish_reason);
      assert.ok(!reasons.includes("stop"), "no finish before the error");
    });

    it("gives a non-streaming client a 502 instead of half an answer", async () => {
      fake.script("fake-model", { failAfterTokens: 3, failMode: "error-event" });
      const res = await ask();
      assert.equal(res.status, 502);
      assert.equal((await errorOf(res)).code, "upstream_error_event");
    });
  });

  it("stops the upstream call when the client goes away", async () => {
    fake.script("fake-model", { tokenDelayMs: 50 });
    const controller = new AbortController();
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "test", stream: true, messages: [{ role: "user", content: "hi" }] }),
      signal: controller.signal,
    });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    controller.abort();
    for (let waited = 0; waited < 2_000 && !log.entries.some((entry) => entry.event === "chat"); waited += 10) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(traceLine().outcome, "client_closed");
  });
});
