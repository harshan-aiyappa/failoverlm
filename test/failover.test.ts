/**
 * Mid-stream failover end to end: a client → the gateway → the fake provider.
 * The primary streams part of an answer and then breaks; another target
 * carries it on. The fake doesn't really continue anything, so each backup is
 * scripted with the rest of the sentence, and the tests check what it was sent.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createGatewayServer } from "../src/api/server.ts";
import type { ChatHandler } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import type { ChatHandlerOptions } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { CONTINUE_INSTRUCTION } from "../src/routing/continuation.ts";
import { createHealth } from "../src/routing/health.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider, FailMode } from "../src/testing/fake-provider.ts";
import { estimateTokens } from "../src/usage.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import type { SseEvent } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const FAST_BREAKER = { minCalls: 2, failureRate: 0.5, windowMs: 10_000, coolDownMs: 60_000, maxCoolDownMs: 60_000, random: () => 0.5 };
const QUESTION = [{ role: "user", content: "Tell me about foxes." }];
const REST = " brown fox jumps over the lazy dog.";
/** The primary streams `after` tokens, 10 ms apart, then breaks. */
const dies = (failMode: FailMode, after = 3) => ({ failAfterTokens: after, failMode, tokenDelayMs: 10 });

describe("mid-stream failover, end to end against the fake provider", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let url: string;
  const log = memoryLogger();
  let chat: ChatHandler;
  const useHandler = (options: Partial<ChatHandlerOptions> = {}) => {
    chat = createChatHandler({ env: {}, health: createHealth(FAST_BREAKER), random: () => 0, ...options });
  };

  before(async () => {
    fake = await startFakeProvider();
    const pre = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
    const config = parseConfig(
      {
        providers: {
          fake: { baseUrl: fake.baseUrl, tokenGapTimeoutMs: 300 },
          patient: { baseUrl: fake.baseUrl },
        },
        routes: {
          pair: { targets: [pre("primary"), pre("backup")] },
          instruction: { targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] },
          three: { targets: [pre("primary"), pre("second"), pre("third")] },
          // "inst" comes first in the route, but a prefill target continues before it.
          mixed: { targets: [pre("primary"), { provider: "fake", model: "inst" }, pre("pre")] },
          "no-continue": { targets: [pre("primary"), { provider: "fake", model: "starter", continuation: "none" }] },
          tight: {
            deadlineMs: 1_500,
            targets: [
              { provider: "patient", model: "primary", continuation: "prefill" },
              { provider: "patient", model: "backup", continuation: "prefill" },
            ],
          },
        },
      },
      {},
    );
    gateway = createGatewayServer({ config, log, chat: (context) => chat(context) });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/chat/completions`;
  });
  beforeEach(() => useHandler());
  afterEach(() => {
    fake.reset();
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  const ask = (route: string, extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: route, stream: true, messages: QUESTION, ...extra }),
      signal,
    });
  const streamed = async (route: string, extra: Record<string, unknown> = {}) => {
    const res = await ask(route, extra);
    return { res, events: parseSse(await res.text()) };
  };
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const lastTrace = () => lines("chat").at(-1) as LogFields;
  const sentTo = (model: string) => fake.requests.filter((request) => request.model === model).map((request) => request.body);
  const failoverChunks = (events: SseEvent[]) =>
    chunksOf(events).flatMap((chunk) => (chunk.failover === undefined ? [] : [chunk.failover as Record<string, unknown>]));
  /** One clean, complete answer: the contract holds and [DONE] ends it. */
  const assertComplete = (res: Response, events: SseEvent[], text: string) => {
    assert.equal(res.status, 200);
    assert.equal(textOf(events), text);
    assert.deepEqual(streamContractProblems(events), []);
    assert.equal(lastTrace().outcome, "ok");
  };

  describe("the answer carries on, whichever way the primary breaks", () => {
    const modes: { failMode: FailMode; reason: string }[] = [
      { failMode: "error-event", reason: "upstream_error_event" },
      { failMode: "end-early", reason: "upstream_ended_early" },
      { failMode: "reset", reason: "upstream_connection_lost" },
      { failMode: "stall", reason: "upstream_stalled" },
    ];
    for (const { failMode, reason } of modes) {
      it(`${failMode}: the backup continues by prefill from what the client has seen`, async () => {
        fake.script("primary", dies(failMode));
        fake.script("backup", { text: REST });
        const { res, events } = await streamed("pair");

        const [failover] = failoverChunks(events);
        assert.ok(failover !== undefined, "the client is told");
        assert.equal(failover.from, "fake/primary");
        assert.equal(failover.to, "fake/backup");
        assert.equal(failover.method, "prefill");
        assert.equal(failover.reason, reason);
        // A reset can lose the last token sent before it, so what was seen depends on what arrived.
        const seen = DEFAULT_TEXT.slice(0, Number(failover.seenChars));
        assert.ok(seen === "The quick" || (failMode === "reset" && seen === "The"), `seen "${seen}"`);
        assert.deepEqual(sentTo("backup")[0]?.messages, [...QUESTION, { role: "assistant", content: seen }]);
        assertComplete(res, events, seen + REST);

        const models = chunksOf(events).map((chunk) => chunk.model);
        const at = chunksOf(events).findIndex((chunk) => chunk.failover !== undefined);
        assert.ok(models.slice(0, at).every((model) => model === "primary") && models.slice(at).every((model) => model === "backup"));
        assert.equal(lastTrace().failovers, 1);
        assert.equal(lastTrace().model, "backup");
      });
    }

    it("instruction: the backup gets the answer so far and a request to continue it", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { res, events } = await streamed("instruction");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(failoverChunks(events)[0]?.method, "instruction");
      assert.deepEqual(sentTo("backup")[0]?.messages, [
        ...QUESTION,
        { role: "assistant", content: "The quick" },
        { role: "user", content: CONTINUE_INSTRUCTION },
      ]);
    });

    it("the client never sees a half word: the held-back word is not sent twice", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { events } = await streamed("pair");
      const pieces = chunksOf(events).flatMap((chunk) => {
        const content = (chunk.choices as { delta?: { content?: string } }[])[0]?.delta?.content;
        return typeof content === "string" ? [content] : [];
      });
      assert.equal(pieces.join("").match(/brown/g)?.length, 1);
    });

    it("works for a client that asked for one JSON reply too", async () => {
      fake.script("primary", dies("reset"));
      fake.script("backup", { text: REST });
      const res = await ask("pair", { stream: false });
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      const failovers = body.failovers as Record<string, unknown>[];
      const seen = DEFAULT_TEXT.slice(0, Number(failovers[0]?.seenChars));
      const choice = (body.choices as { message: { content: string } }[])[0];
      assert.equal(choice?.message.content, seen + REST);
      assert.equal(body.model, "backup");
    });
  });

  describe("who continues", () => {
    it("prefill targets go before instruction targets, whatever the route's order", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("pre", { text: REST });
      const { res, events } = await streamed("mixed");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(sentTo("inst").length, 0);
    });

    it("a target that can't continue is passed over, and a 400 on a continuation moves on instead of stopping", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("pre", { status: 400 }); // e.g. a model that rejects prefill
      fake.script("inst", { text: REST });
      const { res, events } = await streamed("mixed");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(failoverChunks(events)[0]?.to, "fake/inst");
    });

    it("a target marked 'none' never continues: the client keeps all it got, then an error and no [DONE]", async () => {
      fake.script("primary", dies("error-event", 3));
      const { res, events } = await streamed("no-continue");
      assert.equal(res.status, 200);
      assert.equal(textOf(events), "The quick brown", "the held-back word goes out when nobody continues");
      const last = chunksOf(events).at(-1) as Record<string, unknown>;
      assert.equal((last.error as Record<string, unknown>).code, "upstream_error_event");
      assert.ok(streamContractProblems(events).includes("the stream does not end with data: [DONE]"));
      assert.equal(sentTo("starter").length, 0);
      assert.equal(lastTrace().outcome, "upstream_error_event");
    });

    it("when every continuation fails, the error says what was tried", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { status: 503 }, { status: 503 });
      const { events } = await streamed("pair");
      const last = chunksOf(events).at(-1) as { error: { message: string } };
      assert.match(last.error.message, /no target could continue it: fake\/backup HTTP 503; fake\/backup HTTP 503 \(retry\)$/);
      assert.equal(textOf(events), "The quick brown");
    });

    it("a second break is survived too; the third continues from all the client has, the second's words included", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("second", { text: REST, failAfterTokens: 2, failMode: "end-early" }); // " brown fox", then gone
      fake.script("third", { text: " fox jumps over the lazy dog." }); // carries on after " brown"
      const { res, events } = await streamed("three");
      assertComplete(res, events, DEFAULT_TEXT);
      const [one, two] = failoverChunks(events);
      assert.equal(one?.to, "fake/second");
      assert.equal(two?.from, "fake/second");
      assert.equal(two?.to, "fake/third");
      assert.equal(two?.seenChars, "The quick brown".length, "the cleaner decided at once, so ' brown' went out");
      assert.deepEqual(sentTo("third")[0]?.messages.at(-1), { role: "assistant", content: "The quick brown" });
    });

    it("a continuation that dies while its cleaner is still waiting adds nothing", async () => {
      useHandler({ cleanJoin: (_seen, next, complete) => (complete ? { ok: true, text: next } : { wait: true }) });
      fake.script("primary", dies("error-event", 3));
      fake.script("second", { text: REST, failAfterTokens: 2, failMode: "end-early" });
      fake.script("third", { text: REST });
      const { res, events } = await streamed("three");
      assertComplete(res, events, DEFAULT_TEXT);
      const [, two] = failoverChunks(events);
      assert.equal(two?.seenChars, "The quick".length, "the second's opening never reached the client");
      assert.deepEqual(sentTo("third")[0]?.messages.at(-1), { role: "assistant", content: "The quick" });
    });

    it("nothing seen yet (only an unfinished word): the backup restarts from scratch, unseen", async () => {
      fake.script("primary", dies("error-event", 1));
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(failoverChunks(events)[0]?.method, "restart");
      assert.deepEqual(sentTo("backup")[0]?.messages, QUESTION, "the original request, unchanged");
    });
  });

  describe("the join", () => {
    it("a cleaner that keeps waiting gets at most 64 characters of the opening; the rest streams as it comes", async () => {
      const calls: [string, string, boolean][] = [];
      useHandler({
        cleanJoin: (seen, next, complete) => {
          calls.push([seen, next, complete]);
          return complete ? { ok: true, text: next.toUpperCase() } : { wait: true };
        },
      });
      const long = `${REST} Then it naps in the warm afternoon sun for a long while.`;
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: long });
      const { events } = await streamed("pair");
      assert.ok(calls.length > 1, "asked again as the opening grew");
      const [seen, opening, complete] = calls.at(-1) ?? ["", "", false];
      assert.equal(seen, "The quick");
      assert.equal(complete, true);
      assert.ok(opening.length >= 64 && long.startsWith(opening), `buffered ${opening.length} chars`);
      assert.ok(calls.slice(0, -1).every(([, , done]) => !done), "complete only on the last call");
      assert.equal(textOf(events), seen + opening.toUpperCase() + long.slice(opening.length));
    });

    it("text flows as soon as the cleaner decides (checkpoint 1: no fixed 64-character wait)", async () => {
      const calls: string[] = [];
      useHandler({
        cleanJoin: (_seen, next) => {
          calls.push(next);
          return { ok: true, text: next };
        },
      });
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(calls.length, 1, "asked once");
      assert.ok((calls[0] ?? "").length < 64, `decided on the first chunk (${(calls[0] ?? "").length} chars)`);
    });

    it("a continuation that ends while the cleaner waits is decided as complete", async () => {
      const calls: boolean[] = [];
      useHandler({
        cleanJoin: (_seen, next, complete) => {
          calls.push(complete);
          return complete ? { ok: true, text: next } : { wait: true };
        },
      });
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(calls.at(-1), true);
    });

    it("a join the cleaner can't fix is still shown, and counted", async () => {
      useHandler({ cleanJoin: (_seen, next) => ({ ok: false, reason: "restarted_sentence", text: next }) });
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(lastTrace().joinsBroken, 1);
      assert.equal(lines("join_broken")[0]?.reason, "restarted_sentence");
    });
  });

  describe("holding back the last word (checkpoint 1)", () => {
    const gap = 60;
    const firstWordWait = () => {
      const trace = lastTrace();
      return Number(trace.firstVisibleMs) - Number(trace.ttftMs);
    };
    it("holds it back when another target could carry the answer on: the first word waits one token gap", async () => {
      fake.script("primary", { tokenDelayMs: gap });
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.ok(firstWordWait() >= gap - 15, `first visible ${firstWordWait()} ms after the first token`);
    });
    it("doesn't when nobody could continue it: the first word goes out as it arrives", async () => {
      fake.script("primary", { tokenDelayMs: gap });
      const { res, events } = await streamed("no-continue");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.ok(firstWordWait() < gap / 2, `first visible ${firstWordWait()} ms after the first token`);
    });
  });

  describe("around the join", () => {
    it("keeps the client's connection alive while the backup starts", async () => {
      useHandler({ keepAliveMs: 50 });
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST, firstTokenDelayMs: 400 });
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      const keepAlives = events.filter((event) => event.comments.includes("keep-alive")).length;
      assert.ok(keepAlives >= 4, `${keepAlives} keep-alives over a 400 ms start`);
    });

    it("the backup's max_tokens shrinks by what the answer already holds", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      await (await ask("pair", { max_tokens: 50 })).text();
      assert.equal(sentTo("backup")[0]?.max_tokens, 50 - estimateTokens("The quick"));
    });

    it("each attempt's usage is settled on its own; the client's usage is the sum", async () => {
      fake.script("primary", dies("error-event", 3));
      fake.script("backup", { text: REST });
      const { events } = await streamed("pair", { stream_options: { include_usage: true } });
      const [primary, backup] = lines("attempt_end");
      assert.equal(primary?.result, "upstream_error_event");
      assert.equal(primary?.usageEstimated, true, "the primary died before sending usage: estimated, and marked");
      assert.equal(backup?.result, "finished");
      assert.equal(backup?.usageEstimated, false, "the backup's usage is the provider's own");
      const usage = chunksOf(events).at(-1)?.usage as Record<string, unknown>;
      assert.equal(usage.prompt_tokens, Number(primary?.inputTokens) + Number(backup?.inputTokens));
      assert.equal(usage.completion_tokens, Number(primary?.outputTokens) + Number(backup?.outputTokens));
      assert.equal(usage.estimated, true);
    });

    it("a break mid-answer counts against the primary's breaker; once open, the backup answers from the start", async () => {
      for (let i = 0; i < 2; i++) {
        fake.script("primary", dies("error-event", 3));
        fake.script("backup", { text: REST });
        await (await ask("pair")).text();
      }
      assert.deepEqual(
        lines("breaker").map((fields) => `${fields.model}: ${fields.from} → ${fields.to}`),
        ["primary: closed → open"],
      );
      const calls = sentTo("primary").length;
      const { res, events } = await streamed("pair");
      assertComplete(res, events, DEFAULT_TEXT);
      assert.equal(sentTo("primary").length, calls, "not called while open");
      assert.equal(failoverChunks(events).length, 0);
      assert.equal(lastTrace().fallback, true);
    });
  });

  describe("no failover", () => {
    it("when the deadline runs out: the deadline is the caller's whole wait", async () => {
      fake.script("primary", { tokenDelayMs: 400 });
      const { events } = await streamed("tight");
      assert.equal(lastTrace().outcome, "deadline_exceeded");
      assert.equal(sentTo("backup").length, 0);
      assert.equal(failoverChunks(events).length, 0);
    });

    it("when the client leaves", async () => {
      fake.script("primary", { tokenDelayMs: 100 });
      const controller = new AbortController();
      const res = await ask("pair", {}, controller.signal);
      const reader = res.body?.getReader();
      await reader?.read();
      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(sentTo("backup").length, 0);
      assert.equal(lastTrace().outcome, "client_closed");
    });
  });
});
