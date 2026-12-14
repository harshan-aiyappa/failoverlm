/**
 * Shutdown waits for requests that are still finishing after their client has the whole answer.
 *
 * Found in the release verification (14 Dec): `measure:telemetry` counted 211 of 212 requests in
 * Prometheus. The last chat's client had its answer and its connection had closed, so `server.close()`
 * called back and the gateway shut telemetry down, while that request was still writing its ledger
 * row; its SLI count and root span came after the shutdown and were dropped. Reproduced 2 times in 10
 * with three chats and a SIGTERM from the shell after the last one, and 10 in 10 with the SIGTERM sent
 * as the client reads the last answer (10 in 10 counted with the fix). The fix: `whenIdle` resolves only once
 * every request has been logged, counted and its span ended, and the gateway closes the stores and
 * flushes telemetry after it.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChatHandler } from "../src/api/server.ts";
import { createGatewayServer, whenIdle } from "../src/api/server.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";

const config = parseConfig(
  {
    providers: { ollama: { baseUrl: "http://localhost:11434/v1" } },
    routes: { default: { targets: [{ provider: "ollama", model: "mistral" }] } },
  },
  {},
);

async function start(chat: ChatHandler) {
  const log = memoryLogger();
  const server = createGatewayServer({ config, log, chat });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = async () => {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "default", messages: [{ role: "user", content: "hi" }] }),
    });
    await res.text();
    return res.status;
  };
  return { server, log, base, ask };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const answer: ChatHandler = async ({ res }) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
};

describe("shutdown", () => {
  it("waits for a request that is still finishing after its client has the whole answer", async () => {
    let finishLedger!: () => void;
    const ledgerWritten = new Promise<void>((resolve) => (finishLedger = resolve));
    const { server, log, ask } = await start(async (context) => {
      await answer(context);
      await ledgerWritten; // the settle and the ledger write, after the answer has gone out
    });

    assert.equal(await ask(), 200);
    await close(server); // every connection is closed: all the gateway used to wait for
    assert.equal(log.entries.filter((entry) => entry.event === "request").length, 0, "the request isn't recorded yet");

    let idle: boolean | undefined;
    const waiting = whenIdle(server, 5_000).then((value) => (idle = value));
    await sleep(50);
    assert.equal(idle, undefined, "still waiting for the request");

    finishLedger();
    await waiting;
    assert.equal(idle, true);
    assert.equal(log.entries.filter((entry) => entry.event === "request").length, 1, "logged and counted before whenIdle resolved");
  });

  it("resolves at once when nothing is running, whatever the earlier requests were", async () => {
    const { server, base, ask } = await start(answer);
    assert.equal(await whenIdle(server, 1_000), true, "before any request");
    assert.equal(await ask(), 200);
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/nowhere`, { method: "POST" })).status, 404);
    const malformed = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    assert.equal(malformed.status, 400);
    await sleep(20); // let the last close events land
    const t0 = performance.now();
    assert.equal(await whenIdle(server, 1_000), true, "every kind of request leaves the count");
    assert.ok(performance.now() - t0 < 100, "without waiting for the timeout");
    await close(server);
  });

  it("gives up after its timeout on a request that never finishes", async () => {
    const { server, ask } = await start(async (context) => {
      await answer(context);
      await new Promise(() => {}); // a ledger write that never returns
    });
    assert.equal(await ask(), 200);
    await close(server);
    const t0 = performance.now();
    assert.equal(await whenIdle(server, 100), false);
    assert.ok(performance.now() - t0 >= 95, "it waited the timeout");
  });
});
