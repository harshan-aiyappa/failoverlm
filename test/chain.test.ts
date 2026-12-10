/**
 * The chain end to end: a client → the gateway → the fake provider, with
 * routes of two targets. Everything that can go wrong before the first token
 * is staged on the first target; the client should see one clean answer.
 *
 * Breakers here trip fast (≥ 50% of ≥ 2 calls) and cool down for 300 ms, and
 * retries wait 0 ms, so the suite runs in seconds.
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
import type { ChatHandlerOptions } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import type { LogFields } from "../src/log.ts";
import { DEFAULT_RATE_LIMIT_COOL_DOWN_MS } from "../src/routing/failures.ts";
import { createHealth } from "../src/routing/health.ts";
import { createRetryBudget } from "../src/routing/retry.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider, Scenario } from "../src/testing/fake-provider.ts";
import { chunksOf, parseSse, textOf } from "./helpers/sse.ts";
import { streamContractProblems } from "./helpers/stream-contract.ts";

const FAST_BREAKER = { minCalls: 2, failureRate: 0.5, windowMs: 10_000, coolDownMs: 300, maxCoolDownMs: 1_000, random: () => 0.5 };

describe("the chain, end to end against the fake provider", () => {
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
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const closedPort = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    const config = parseConfig(
      {
        providers: {
          fake: { baseUrl: fake.baseUrl },
          // A second account on the same fake server: its own rate-limit rest.
          other: { baseUrl: fake.baseUrl },
          gone: { baseUrl: `http://127.0.0.1:${closedPort}/v1` },
          quick: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 200, tokenGapTimeoutMs: 200 },
          slow: { baseUrl: fake.baseUrl, firstTokenTimeoutMs: 1_200 },
        },
        routes: {
          chain: { targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] },
          cross: { targets: [{ provider: "fake", model: "primary" }, { provider: "other", model: "backup" }] },
          "gone-first": { targets: [{ provider: "gone", model: "primary" }, { provider: "fake", model: "backup" }] },
          quick: { targets: [{ provider: "quick", model: "primary" }, { provider: "quick", model: "backup" }] },
          tight: { deadlineMs: 2_000, targets: [{ provider: "slow", model: "primary" }, { provider: "slow", model: "backup" }] },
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
      body: JSON.stringify({ model: route, stream: true, messages: [{ role: "user", content: "Tell me about foxes." }], ...extra }),
      signal,
    });
  const streamed = async (route: string) => {
    const res = await ask(route);
    return { res, events: parseSse(await res.text()) };
  };
  const callsTo = (model: string) => fake.requests.filter((request) => request.model === model).length;
  const lines = (event: string): LogFields[] => log.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
  const lastTrace = () => lines("chat").at(-1) as LogFields;
  const errorOf = async (res: Response) => ((await res.json()) as { error: Record<string, unknown> }).error;
  const breakerMoves = () => lines("breaker").map((fields) => `${fields.model}: ${fields.from} → ${fields.to}`);
  /** One clean answer from the backup, whatever happened to the primary. */
  const assertBackupAnswered = (res: Response, events: ReturnType<typeof parseSse>, provider = "other") => {
    assert.equal(res.status, 200);
    assert.equal(textOf(events), DEFAULT_TEXT);
    assert.deepEqual(streamContractProblems(events), []);
    assert.ok(chunksOf(events).every((chunk) => chunk.model === "backup"), "the response names the model that answered");
    const trace = lastTrace();
    assert.equal(trace.outcome, "ok");
    assert.equal(trace.provider, provider);
    assert.equal(trace.model, "backup");
    assert.equal(trace.fallback, true);
  };

  describe("the primary dies before the first token: the backup answers", () => {
    const deaths: [string, Scenario[]][] = [
      ["a 5xx, and again on its one retry", [{ status: 503 }, { status: 503 }]],
      ["a reset before any text", [{ failMode: "reset" }]],
      ["an error event before any text", [{ failMode: "error-event" }]],
      ["a stream that ends before any text", [{ failMode: "end-early" }]],
      ["an empty answer", [{ text: "" }]],
      ["a 429 (our quota)", [{ status: 429, retryAfterSeconds: 5 }]],
      ["a 401 (our key)", [{ status: 401 }]],
      ["a 404 (our model name)", [{ status: 404 }]],
    ];
    for (const [name, scenarios] of deaths) {
      it(name, async () => {
        fake.script("primary", ...scenarios);
        const { res, events } = await streamed("cross");
        assertBackupAnswered(res, events);
      });
    }

    it("a provider that can't be reached", async () => {
      const { res, events } = await streamed("gone-first");
      assertBackupAnswered(res, events, "fake");
      assert.equal(lines("attempt")[0]?.result, "upstream_unreachable");
    });

    it("no text within the first-token limit, keep-alive comments or not", async () => {
      for (const scenario of [{ firstTokenDelayMs: 5_000 }, { firstTokenDelayMs: 5_000, keepAliveEveryMs: 50 }]) {
        fake.script("primary", scenario);
        const started = performance.now();
        const { res, events } = await streamed("quick");
        assertBackupAnswered(res, events, "quick");
        assert.ok(performance.now() - started < 1_500, "failed over at the 200 ms limit, not after 5 s");
        assert.equal(lines("attempt").find((fields) => fields.model === "primary")?.result, "first_token_timeout");
        log.entries.length = 0;
      }
    });
  });

  describe("retries", () => {
    it("retries a transient 5xx once on the same target", async () => {
      fake.script("primary", { status: 503 });
      const { res, events } = await streamed("chain");
      assert.equal(res.status, 200);
      assert.equal(textOf(events), DEFAULT_TEXT);
      assert.equal(lastTrace().model, "primary");
      assert.equal(lastTrace().attempts, 2);
      assert.equal(lastTrace().fallback, false);
      assert.deepEqual([callsTo("primary"), callsTo("backup")], [2, 0]);
    });

    it("waits out a short Retry-After before retrying", async () => {
      fake.script("primary", { status: 503, retryAfterSeconds: 1 });
      const started = performance.now();
      const { res } = await streamed("chain");
      assert.equal(res.status, 200);
      assert.ok(performance.now() - started >= 1_000, "waited the second it asked for");
      assert.deepEqual([callsTo("primary"), callsTo("backup")], [2, 0]);
    });

    it("skips the retry when Retry-After asks for longer than it's worth waiting", async () => {
      fake.script("primary", { status: 503, retryAfterSeconds: 30 });
      const started = performance.now();
      const { res, events } = await streamed("cross");
      assertBackupAnswered(res, events);
      assert.ok(performance.now() - started < 1_000);
      assert.equal(callsTo("primary"), 1);
    });

    it("stops at a 400: every other target would refuse the request too", async () => {
      fake.script("primary", { status: 400 });
      const res = await ask("chain");
      assert.equal(res.status, 400);
      const error = await errorOf(res);
      assert.equal(error.code, "upstream_rejected_request");
      assert.match(String(error.message), /fake\/primary HTTP 400/);
      assert.deepEqual([callsTo("primary"), callsTo("backup")], [1, 0]);
    });

    it("stops retrying when the retry budget is spent", async () => {
      // Default breaker settings: the fast ones would trip on these 503s and hide the budget.
      useHandler({ retryBudget: createRetryBudget({ ratio: 0, burst: 1 }), health: createHealth() });
      fake.script("primary", { status: 503 }, { status: 503 }, { status: 503 });
      await (await ask("chain")).text(); // the budget's one retry: primary twice, then the backup
      assert.equal(callsTo("primary"), 2);
      await (await ask("chain")).text(); // no retry left: primary once, then the backup
      assert.equal(callsTo("primary"), 3);
      assert.equal(lastTrace().model, "backup");
    });
  });

  describe("a 429 rests the whole provider account", () => {
    it("the next request skips the rested account without calling it", async () => {
      fake.script("primary", { status: 429, retryAfterSeconds: 5 });
      await (await ask("cross")).text();
      const { res, events } = await streamed("cross");
      assertBackupAnswered(res, events);
      assert.equal(callsTo("primary"), 1, "not called while resting");
      assert.equal(lines("attempt").at(-2)?.result, "skipped_rate_limited");
      assert.deepEqual(breakerMoves(), [], "a 429 never touches the breaker");
    });

    it("every model on the rested account is skipped; the client gets 429 with Retry-After", async () => {
      fake.script("primary", { status: 429, retryAfterSeconds: 5 });
      const res = await ask("chain");
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), "5");
      assert.equal((await errorOf(res)).code, "upstream_rate_limited");
      assert.equal(callsTo("backup"), 0, "the backup shares the account, so it rests too");
    });

    it("a 429 with no Retry-After: the client is told the 30 s the account rests, not 1 s", async () => {
      fake.script("primary", { status: 429 });
      const res = await ask("chain");
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), String(DEFAULT_RATE_LIMIT_COOL_DOWN_MS / 1000));
      assert.equal((await errorOf(res)).code, "upstream_rate_limited");
    });

    it("a 503 then a 429: the 502 says when the rested account can be tried again (checkpoint 1)", async () => {
      fake.script("primary", { status: 503 }, { status: 503 });
      fake.script("backup", { status: 429 });
      const res = await ask("cross");
      assert.equal(res.status, 502);
      assert.equal(res.headers.get("retry-after"), String(DEFAULT_RATE_LIMIT_COOL_DOWN_MS / 1000));
      assert.equal((await errorOf(res)).code, "upstream_rate_limited");
    });

    it("a Retry-After past the 10-minute cap: the client is told the capped rest the gateway enforces", async () => {
      // Two accounts, both asking for an hour: no shorter rest on the route can hide the cap.
      fake.script("primary", { status: 429, retryAfterSeconds: 3_600 });
      fake.script("backup", { status: 429, retryAfterSeconds: 3_600 });
      const res = await ask("cross");
      assert.equal(res.status, 429);
      assert.equal(res.headers.get("retry-after"), "600");
      assert.equal((await errorOf(res)).code, "upstream_rate_limited");
    });
  });

  describe("circuit breakers", () => {
    // Tripped with error events, not resets: fetch can miss a reset that arrives together with the
    // headers on a reused connection, and then only the 10 s first-token timer ends the attempt.
    const tripPrimary = async () => {
      fake.script("primary", { failMode: "error-event" }, { failMode: "error-event" });
      for (let i = 0; i < 2; i++) await (await ask("chain")).text();
      assert.deepEqual(breakerMoves(), ["primary: closed → open"]);
    };

    it("once open, the primary gets no calls until the cool-down; then one probe closes it", async () => {
      await tripPrimary();
      for (let i = 0; i < 3; i++) {
        const { res, events } = await streamed("chain");
        assertBackupAnswered(res, events, "fake");
      }
      assert.equal(callsTo("primary"), 2, "no calls to an open circuit");
      assert.equal(lines("attempt").filter((fields) => fields.result === "skipped_circuit_open").length, 3);

      await sleep(350);
      const { res } = await streamed("chain");
      assert.equal(res.status, 200);
      assert.equal(lastTrace().model, "primary", "the probe went to the primary and it answered");
      assert.deepEqual(breakerMoves(), ["primary: closed → open", "primary: half_open → closed"]);
    });

    it("a failed probe reopens it, and it stays shut to calls", async () => {
      await tripPrimary();
      await sleep(350);
      fake.script("primary", { failMode: "error-event" });
      const { res, events } = await streamed("chain");
      assertBackupAnswered(res, events, "fake");
      assert.deepEqual(breakerMoves(), ["primary: closed → open", "primary: half_open → open"]);
      await (await ask("chain")).text();
      assert.equal(callsTo("primary"), 3, "two trips and one probe, nothing more");
    });

    it("a client that leaves during the probe doesn't leave the breaker stuck half-open", async () => {
      await tripPrimary();
      await sleep(350);
      fake.script("primary", { firstTokenDelayMs: 5_000 });
      const leaving = new AbortController();
      const pending = ask("chain", {}, leaving.signal).catch(() => undefined);
      await sleep(100);
      leaving.abort();
      await pending;
      for (let waited = 0; waited < 2_000 && !lines("chat").some((fields) => fields.outcome === "client_closed"); waited += 10) await sleep(10);
      assert.deepEqual(breakerMoves(), ["primary: closed → open", "primary: half_open → open"], "the abandoned probe counts as failed");

      await sleep(650); // the doubled cool-down
      const { res } = await streamed("chain");
      assert.equal(res.status, 200);
      assert.equal(lastTrace().model, "primary", "a new probe was let through");
    });

    it("with every circuit open: 503 at once, and nothing is called", async () => {
      fake.script("primary", { failMode: "error-event" }, { failMode: "error-event" });
      fake.script("backup", { failMode: "error-event" }, { failMode: "error-event" });
      for (let i = 0; i < 2; i++) {
        const failed = await ask("chain");
        assert.equal(failed.status, 502);
        assert.equal(failed.headers.get("retry-after"), null, "no rest or cool-down known yet");
      }
      const res = await ask("chain");
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), "1", "when the first circuit lets its probe through (checkpoint 1)");
      const error = await errorOf(res);
      assert.equal(error.code, "no_target_available");
      assert.equal(error.message, "no target is available right now: fake/primary skipped (circuit open); fake/backup skipped (circuit open)");
      assert.deepEqual([callsTo("primary"), callsTo("backup")], [2, 2]);
    });
  });

  describe("timers", () => {
    it("the token-gap timer catches an answer that stalls part way, and the backup carries on", async () => {
      fake.script("primary", { failAfterTokens: 3, failMode: "stall" });
      fake.script("backup", { text: " brown fox jumps over the lazy dog." });
      const started = performance.now();
      const { res, events } = await streamed("quick");
      assert.equal(res.status, 200);
      assert.equal(textOf(events), DEFAULT_TEXT);
      assert.equal(lastTrace().outcome, "ok");
      const failover = lines("failover")[0] as LogFields;
      assert.equal(failover.reason, "upstream_stalled");
      assert.ok(Number(failover.silentMs) >= 190 && Number(failover.silentMs) < 600, `stall caught after ${failover.silentMs} ms of silence (limit 200)`);
      assert.ok(performance.now() - started < 1_500, "cut at the 200 ms gap, not left hanging");
    });

    it("one deadline: the second attempt only gets the time that's left, then 504", async () => {
      fake.script("primary", { firstTokenDelayMs: 10_000 });
      fake.script("backup", { firstTokenDelayMs: 10_000 });
      const started = performance.now();
      const res = await ask("tight");
      const took = performance.now() - started;
      assert.equal(res.status, 504);
      assert.equal((await errorOf(res)).code, "deadline_exceeded");
      assert.ok(took >= 1_900 && took < 2_600, `took ${Math.round(took)} ms against a 2,000 ms deadline`);
      const backup = lines("attempt").find((fields) => fields.model === "backup");
      assert.ok(Number(backup?.ms) < 1_000, `the backup got what was left (${backup?.ms} ms), not its own 1,200 ms`);
      assert.deepEqual(breakerMoves(), [], "a limit cut short by the deadline is no evidence against the backup");
    });

    it("the deadline covers the whole answer, not just its start", async () => {
      fake.script("primary", { tokenDelayMs: 400 }); // 10 tokens: about 3.6 s
      const started = performance.now();
      const { res, events } = await streamed("tight");
      assert.equal(res.status, 200);
      assert.ok(textOf(events).startsWith("The quick"));
      assert.equal(lastTrace().outcome, "deadline_exceeded");
      assert.ok(performance.now() - started < 2_600);
    });
  });
});
