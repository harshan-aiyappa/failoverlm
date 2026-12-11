/**
 * Checkpoint 2, end to end: a client → the gateway → the fake provider.
 *
 * - Thinking is a sign of life: a thinking chunk restarts the first-token and
 *   token-gap timers, so a model that reasons for a while isn't cut as stuck.
 *   The route's deadline still bounds the whole request.
 * - A refusal (a clean end, finish content_filter, no text) is the answer by
 *   default. A route can opt in to trying the next target instead.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { createHealth } from "../src/routing/health.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const QUESTION = [{ role: "user", content: "Tell me about foxes." }];
/** A refusal as providers send it: no text, a clean end, finish content_filter. */
const REFUSAL = { text: "", finishReason: "content_filter" } as const;

describe("thinking and refusals, end to end", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  const log = memoryLogger();

  before(async () => {
    fake = await startFakeProvider();
    const target = (model: string) => ({ provider: "thinker", model, continuation: "prefill" });
    const config = parseConfig(
      {
        // Both waits are 200 ms: any pause longer than that without a sign of life is "stuck".
        providers: { thinker: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 200, tokenGapTimeoutMs: 200 } },
        routes: {
          pair: { targets: [target("a"), target("b")] },
          bounded: { deadlineMs: 1_000, targets: [target("a"), target("b")] },
          "refusal-next": { onRefusal: "next", targets: [target("a"), target("b")] },
        },
      },
      {},
    );
    const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0 });
    gateway = createGatewayServer({ config, log, chat });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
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

  const ask = (route: string, stream = true) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: route, stream, messages: QUESTION }) });
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const attempts = () => lines("attempt").map((fields) => `${String(fields.model)} ${String(fields.result)}`);

  describe("thinking is a sign of life", () => {
    it("keeps the first-token wait open while the model thinks, past the 200 ms limit", async () => {
      fake.script("a", { firstTokenDelayMs: 700, thinkingEveryMs: 50 });
      const res = await ask("pair");
      const events = parseSse(await res.text());
      assert.equal(res.status, 200);
      assert.equal(textOf(events), DEFAULT_TEXT, "the thinking text never reaches the client");
      assert.deepEqual(streamContractProblems(events), []);
      assert.deepEqual(attempts(), ["a answering"]);
    });

    it("without thinking, the same wait is cut at 200 ms and the next target answers", async () => {
      fake.script("a", { firstTokenDelayMs: 700 });
      const res = await ask("pair");
      assert.equal(textOf(parseSse(await res.text())), DEFAULT_TEXT);
      assert.deepEqual(attempts(), ["a first_token_timeout", "b answering"]);
    });

    it("keeps the token-gap timer alive between tokens too", async () => {
      fake.script("a", { text: "One two three.", tokenDelayMs: 450, thinkingEveryMs: 50 });
      const res = await ask("pair");
      const events = parseSse(await res.text());
      assert.equal(textOf(events), "One two three.");
      assert.equal(chunksOf(events).filter((chunk) => chunk.failover !== undefined).length, 0, "no failover: the gaps had signs of life");
      assert.equal(lines("chat").at(-1)?.outcome, "ok");
    });

    it("never past the route's deadline: a model that only thinks is cut at 1 s", async () => {
      fake.script("a", { firstTokenDelayMs: 5_000, thinkingEveryMs: 50 });
      const started = performance.now();
      const res = await ask("bounded", false);
      const body = (await res.json()) as { error: { code: string } };
      const took = performance.now() - started;
      assert.equal(res.status, 504);
      assert.equal(body.error.code, "deadline_exceeded");
      assert.ok(took < 1_500, `cut near the deadline, took ${Math.round(took)} ms`);
      assert.equal(fake.requests.filter((request) => request.model === "b").length, 0, "no time was left to try b");
    });
  });

  describe("refusals", () => {
    it("are the answer by default: a 200 with no text and finish content_filter; nothing else is tried", async () => {
      fake.script("a", REFUSAL);
      const res = await ask("pair", false);
      assert.equal(res.status, 200);
      const reply = (await res.json()) as { choices: { message: { content: string }; finish_reason: string }[] };
      assert.equal(reply.choices[0]?.message.content, "");
      assert.equal(reply.choices[0]?.finish_reason, "content_filter");
      assert.deepEqual(attempts(), ["a answering"]);
      assert.equal(lines("attempt")[0]?.refused, true);
      assert.equal(fake.requests.length, 1);
    });

    it("stream the same way: one finish chunk with content_filter, then [DONE]", async () => {
      fake.script("a", REFUSAL);
      const res = await ask("pair");
      const events = parseSse(await res.text());
      assert.equal(res.status, 200);
      assert.equal(textOf(events), "");
      assert.deepEqual(
        chunksOf(events).flatMap((chunk) => (chunk.choices as { finish_reason: string | null }[]).map((choice) => choice.finish_reason)).filter((reason) => reason !== null),
        ["content_filter"],
      );
      assert.deepEqual(streamContractProblems(events), []);
    });

    it("move on to the next target on a route that opts in (onRefusal: next)", async () => {
      fake.script("a", REFUSAL);
      const res = await ask("refusal-next", false);
      assert.equal(res.status, 200);
      const reply = (await res.json()) as { choices: { message: { content: string } }[] };
      assert.equal(reply.choices[0]?.message.content, DEFAULT_TEXT);
      assert.deepEqual(attempts(), ["a upstream_refused", "b answering"]);
    });

    it("when every target refuses on such a route, the request fails and says so", async () => {
      fake.script("a", REFUSAL);
      fake.script("b", REFUSAL);
      const res = await ask("refusal-next", false);
      assert.equal(res.status, 502);
      const { error } = (await res.json()) as { error: { message: string } };
      assert.match(error.message, /refused to answer \(content filter\)/);
      assert.deepEqual(attempts(), ["a upstream_refused", "b upstream_refused"]);
    });
  });
});
