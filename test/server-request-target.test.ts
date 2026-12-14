/**
 * A request target the gateway can't read as a path is refused with a 400; it doesn't stop the gateway.
 *
 * Found in the release audit (14 Dec): one `GET //` from any client, no key needed, stopped the gateway
 * process. The server read the path with `new URL(target, "http://gateway")`, which throws on a target
 * that reads as a URL with a missing or bad host ("//", "http://", "//host:99999/"). The throw happened in
 * the request listener, outside any catch, so it was uncaught and Node exited. Without the fix this file
 * fails: the same throw reaches the test process as an uncaught exception.
 *
 * The requests are sent over a raw socket, as a client that doesn't tidy its target would send them.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChatHandler } from "../src/api/server.ts";
import { createGatewayServer } from "../src/api/server.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";

/** Each reads as a URL with a missing or bad host; each one stopped the gateway before the fix. */
const UNREADABLE = ["//", "///", "//[", "//@", "//:", "//a:99999/", "//\\", "http://", "https://", "http://["];
const REFUSAL = '"message":"the request target is not a path","type":"invalid_request_error"';

/** One request over a raw socket: its status (0 if no answer came) and its raw body. */
function rawRequest(port: number, method: string, target: string, requestId?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      const id = requestId === undefined ? "" : `x-request-id: ${requestId}\r\n`;
      socket.write(`${method} ${target} HTTP/1.1\r\nHost: test\r\n${id}Connection: close\r\n\r\n`);
    });
    let text = "";
    socket.setEncoding("utf8");
    // No answer in 2 s is a failure, not a hang: before the fix the server threw before answering.
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on("data", (chunk: string) => (text += chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0), body: text.slice(text.indexOf("\r\n\r\n") + 4) });
    });
  });
}

describe("request targets", () => {
  const config = parseConfig(
    {
      providers: { ollama: { baseUrl: "http://localhost:11434/v1" } },
      routes: { default: { targets: [{ provider: "ollama", model: "mistral" }] } },
    },
    {},
  );
  const log = memoryLogger();
  const chat: ChatHandler = async ({ res }) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  };
  const server = createGatewayServer({ config, log, chat });
  let port: number;

  before(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  const requestLines = (requestId: string) => log.entries.filter((entry) => entry.event === "request" && entry.fields.requestId === requestId);

  it("answers each unreadable target with a 400, and keeps serving", async () => {
    for (const target of UNREADABLE) {
      const { status, body } = await rawRequest(port, "GET", target);
      assert.equal(status, 400, `GET ${target}`);
      assert.ok(body.includes(REFUSAL), `GET ${target}: ${body}`);
      assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200, `the gateway still answers after GET ${target}`);
    }
    // POST is refused the same way, before anything else is read.
    assert.equal((await rawRequest(port, "POST", "//")).status, 400);
    const chatted = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "default", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(chatted.status, 200, "a valid chat still goes through");
    assert.equal(log.entries.filter((entry) => entry.event === "error").length, 0, "no request ended in the error path");
  });

  it("logs the refusal once, like any other request, and without the target", async () => {
    const { status } = await rawRequest(port, "GET", "//", "unreadable-target-1");
    assert.equal(status, 400);
    // The log line is written when the response has closed and the handler has finished.
    for (let waited = 0; requestLines("unreadable-target-1").length === 0 && waited < 1_000; waited += 10) await sleep(10);
    await sleep(20);
    const lines = requestLines("unreadable-target-1");
    assert.equal(lines.length, 1, "exactly one request log line");
    const [line] = lines;
    assert.equal(line?.fields.status, 400);
    assert.equal(line?.fields.method, "GET");
    assert.equal(line?.fields.completed, true);
    assert.equal(line?.fields.path, undefined, "the unreadable target isn't logged");
  });

  it("reads every other target exactly as before", async () => {
    // What each target got from the gateway before the fix (probed on main, d134c8d, 14 Dec).
    const before: [method: string, target: string, status: number, body?: string][] = [
      ["GET", "/health", 200, '{"status":"ok"}'],
      ["GET", "/health?x=1", 200, '{"status":"ok"}'],
      ["GET", "//evil.example/health", 200, '{"status":"ok"}'],
      ["GET", "http://x/health", 200, '{"status":"ok"}'],
      ["GET", "/./health", 200, '{"status":"ok"}'],
      ["GET", "/v1/../health", 200, '{"status":"ok"}'],
      ["GET", "/%2e/health", 200, '{"status":"ok"}'],
      ["OPTIONS", "*", 404, "no route for /*"],
      ["GET", "/nope", 404, "no route for /nope"],
      ["GET", "/v1/chat/completions", 405, "use POST"],
    ];
    for (const [method, target, status, body] of before) {
      const got = await rawRequest(port, method, target);
      assert.equal(got.status, status, `${method} ${target}`);
      if (body !== undefined) assert.ok(got.body.includes(body), `${method} ${target}: ${got.body}`);
    }
  });
});
