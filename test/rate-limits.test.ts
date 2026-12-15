/**
 * Whose limit a 429 is, end to end: a client → the gateway → the fake provider, sending 429s in the
 * shapes OpenRouter uses. A limit on the key rests the account; a limit on one model rests that model,
 * and the other models on the same account are still tried. Plain 429s are covered in chain.test.ts.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createGatewayServer } from "../src/api/server.ts";
import type { ChatHandler } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { DEFAULT_RATE_LIMIT_COOL_DOWN_MS } from "../src/routing/failures.ts";
import { createHealth } from "../src/routing/health.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const DEFAULT_REST_SECONDS = String(DEFAULT_RATE_LIMIT_COOL_DOWN_MS / 1000);

describe("rate limits, end to end against the fake provider", () => {
  let fake: FakeProvider;
  /** Answers every call with a 429 whose body starts and never ends. */
  let stalled: Server;
  let stalledCalls = 0;
  let gateway: Server;
  let url: string;
  const log = memoryLogger();
  let chat: ChatHandler;

  before(async () => {
    fake = await startFakeProvider();
    stalled = createServer((req, res) => {
      stalledCalls++;
      req.resume();
      res.writeHead(429, { "content-type": "application/json" });
      res.write('{"error":{"message":"Provider returned error","metadata":{"provider_name":"Slow');
    });
    stalled.listen(0, "127.0.0.1");
    await once(stalled, "listening");
    const prefill = (model: string) => ({ provider: "fake", model, continuation: "prefill" });
    const config = parseConfig(
      {
        providers: {
          fake: { baseUrl: fake.baseUrl },
          other: { baseUrl: fake.baseUrl },
          stalled: { baseUrl: `http://127.0.0.1:${(stalled.address() as AddressInfo).port}/v1` },
        },
        routes: {
          // Three models behind one key, as on OpenRouter's free tier.
          shared: { targets: [prefill("primary"), prefill("backup"), prefill("third")] },
          "shared-then-other": { targets: [prefill("primary"), prefill("backup"), { provider: "other", model: "elsewhere" }] },
          "stalled-first": { targets: [{ provider: "stalled", model: "primary" }, { provider: "stalled", model: "backup" }, { provider: "other", model: "elsewhere" }] },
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
    chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0 });
  });
  afterEach(() => {
    fake.reset();
    stalledCalls = 0;
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    stalled.closeAllConnections();
    stalled.close();
    await fake.close();
  });

  const ask = (route: string) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: route, stream: true, messages: [{ role: "user", content: "Tell me about foxes." }] }),
    });
  const streamed = async (route: string) => {
    const res = await ask(route);
    return { res, events: parseSse(await res.text()) };
  };
  const callsTo = (model: string) => fake.requests.filter((request) => request.model === model).length;
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const attempts = () => lines("attempt").map((fields) => [fields.model, fields.result, fields.restScope]);
  const errorOf = async (res: Response) => ((await res.json()) as { error: Record<string, unknown> }).error;
  const assertAnsweredBy = ({ res, events }: Awaited<ReturnType<typeof streamed>>, model: string) => {
    assert.equal(res.status, 200);
    assert.equal(textOf(events), DEFAULT_TEXT);
    assert.deepEqual(streamContractProblems(events), []);
    assert.equal(lines("chat").at(-1)?.model, model);
  };

  describe("one model's limit, passed on by OpenRouter", () => {
    it("the next model on the same account is tried in the same request, and answers", async () => {
      fake.script("primary", { status: 429, rateLimit: "upstream" });
      assertAnsweredBy(await streamed("shared"), "backup");
      assert.deepEqual(attempts(), [
        ["primary", "upstream_rate_limited", "model"],
        ["backup", "answering", undefined],
      ]);
    });

    it("the next request skips only the limited model", async () => {
      fake.script("primary", { status: 429, rateLimit: "upstream" });
      await streamed("shared");
      log.entries.length = 0;
      assertAnsweredBy(await streamed("shared"), "backup");
      assert.deepEqual(attempts(), [
        ["primary", "skipped_rate_limited", "model"],
        ["backup", "answering", undefined],
      ]);
      assert.equal(callsTo("primary"), 1, "not called while resting");
      assert.deepEqual(lines("breaker"), [], "a 429 never touches the breaker");
    });

    it("the limited model is called again once its rest ends", async () => {
      fake.script("primary", { status: 429, rateLimit: "upstream", retryAfterSeconds: 1 });
      await streamed("shared");
      await sleep(1_050);
      assertAnsweredBy(await streamed("shared"), "primary");
    });

    it("every model limited: one call each, a 429 with the soonest rest, then no calls at all until it ends", async () => {
      fake.script("primary", { status: 429, rateLimit: "upstream", retryAfterSeconds: 20 });
      fake.script("backup", { status: 429, rateLimit: "upstream", retryAfterSeconds: 9 });
      fake.script("third", { status: 429, rateLimit: "upstream" });
      const first = await ask("shared");
      assert.equal(first.status, 429);
      assert.equal(first.headers.get("retry-after"), "9");
      assert.equal((await errorOf(first)).code, "upstream_rate_limited");
      assert.equal(fake.requests.length, 3, "a finite walk: each target once, no retry of a 429");
      for (let i = 0; i < 10; i++) {
        const res = await ask("shared");
        assert.equal(res.status, 429);
        assert.match(String((await errorOf(res)).message), /fake\/primary skipped \(model rate-limited\); fake\/backup skipped \(model rate-limited\)/);
      }
      assert.equal(fake.requests.length, 3, "ten more requests, not one more call");
    });

    it("part way through an answer: the continuation also moves on to the next model of the account", async () => {
      fake.script("primary", { failAfterTokens: 4 });
      fake.script("backup", { status: 429, rateLimit: "upstream" });
      fake.script("third", { continues: true });
      assertAnsweredBy(await streamed("shared"), "third");
      assert.deepEqual(["primary", "backup", "third"].map(callsTo), [1, 1, 1]);
    });

    it("what the provider wrote in the body never reaches the logs or the client", async () => {
      for (const model of ["primary", "backup", "third"]) fake.script(model, { status: 429, rateLimit: "upstream" });
      const seen = `${await (await ask("shared")).text()}${JSON.stringify(log.entries)}`;
      assert.doesNotMatch(seen, /Fake AI Studio|temporarily rate-limited upstream|limit_source/);
    });
  });

  describe("a limit on the key itself", () => {
    it("OpenRouter's own limit still rests every model on the account; another account is tried", async () => {
      fake.script("primary", { status: 429, rateLimit: "account" });
      assertAnsweredBy(await streamed("shared-then-other"), "elsewhere");
      assert.deepEqual(attempts(), [
        ["primary", "upstream_rate_limited", "account"],
        ["backup", "skipped_rate_limited", "account"],
        ["elsewhere", "answering", undefined],
      ]);
    });

    it("a model's limit first, then the key's: the account rests, and nothing on it is called again", async () => {
      fake.script("primary", { status: 429, rateLimit: "upstream", retryAfterSeconds: 60 });
      fake.script("backup", { status: 429, rateLimit: "account" });
      const res = await ask("shared");
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), DEFAULT_REST_SECONDS, "backup and third can be tried after the account's rest");
      assert.equal(callsTo("third"), 0);
      await (await ask("shared")).text();
      assert.equal(fake.requests.length, 2);
    });
  });

  it("a 429 whose body never ends: read as the account's limit after 1 s, and the next account answers", async () => {
    const started = performance.now();
    assertAnsweredBy(await streamed("stalled-first"), "elsewhere");
    const ms = performance.now() - started;
    assert.ok(ms >= 900 && ms < 3_000, `took ${Math.round(ms)} ms: the body gets 1 s, not the 10 s first-token limit`);
    assert.equal(stalledCalls, 1, "its other model rests with the account");
    assert.deepEqual(attempts()[0], ["primary", "upstream_rate_limited", "account"]);
  });
});
