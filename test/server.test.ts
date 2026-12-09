import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChatContext, ChatHandler } from "../src/api/server.ts";
import { createGatewayServer } from "../src/api/server.ts";
import { parseConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";

const config = parseConfig(
  {
    providers: { ollama: { baseUrl: "http://localhost:11434/v1" } },
    routes: { default: { targets: [{ provider: "ollama", model: "mistral" }] } },
  },
  {},
);

describe("gateway HTTP server", () => {
  let server: Server;
  let url: string;
  const log = memoryLogger();
  const calls: ChatContext[] = [];
  let behaviour: ChatHandler = async (context) => {
    context.res.writeHead(200, { "content-type": "application/json" });
    context.res.end(JSON.stringify({ ok: true }));
  };

  before(async () => {
    server = createGatewayServer({
      config,
      log,
      chat: (context) => {
        calls.push(context);
        return behaviour(context);
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    calls.length = 0;
    log.entries.length = 0;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const errorOf = async (res: Response) => ((await res.json()) as { error: Record<string, unknown> }).error;
  const valid = { model: "default", messages: [{ role: "user", content: "hi" }] };

  it("hands a valid request to the chat handler with its route", async () => {
    const res = await post(valid);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.request, valid);
    assert.equal(calls[0]?.route.targets[0]?.model, "mistral");
  });

  it("refuses an unknown route with a 404 that lists the real ones", async () => {
    const res = await post({ ...valid, model: "gpt-9" });
    assert.equal(res.status, 404);
    assert.deepEqual(await errorOf(res), {
      message: 'unknown route "gpt-9"; configured routes: default',
      type: "invalid_request_error",
      param: "model",
      code: "model_not_found",
    });
    const proto = await post({ ...valid, model: "__proto__" });
    assert.equal(proto.status, 404);
    await proto.body?.cancel();
    assert.equal(calls.length, 0);
  });

  it("refuses bad requests with OpenAI-style errors, before any provider is involved", async () => {
    const cases: [Promise<Response>, number, string][] = [
      [post("{"), 400, "body is not valid JSON"],
      [post({ ...valid, tools: [] }), 400, 'unsupported parameter "tools"'],
      [post("x".repeat(1_000_001)), 413, "body is larger than 1000000 bytes"],
      [fetch(`${url}/v1/chat/completions`), 405, "use POST"],
      [fetch(`${url}/v1/models`), 404, "no route for /v1/models"],
    ];
    for (const [response, status, message] of cases) {
      const res = await response;
      assert.equal(res.status, status, message);
      assert.equal((await errorOf(res)).message, message);
    }
    assert.equal(calls.length, 0);
  });

  it("answers /health", async () => {
    const res = await fetch(`${url}/health`);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  it("keeps a sensible client request id, replaces an unsafe one, and logs one line per request", async () => {
    const kept = await post(valid, { "x-request-id": "client-req-42" });
    assert.equal(kept.headers.get("x-request-id"), "client-req-42");
    await kept.text();
    const replaced = await post(valid, { "x-request-id": "bad id with spaces" });
    assert.match(replaced.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
    await replaced.text();
    await sleep(20);

    const lines = log.entries.filter((entry) => entry.event === "request");
    assert.equal(lines.length, 2);
    assert.deepEqual({ ...lines[0]?.fields, durationMs: 0 }, {
      requestId: "client-req-42",
      method: "POST",
      path: "/v1/chat/completions",
      route: "default",
      status: 200,
      durationMs: 0,
      completed: true,
    });
    assert.ok(!JSON.stringify(log.entries).includes('"hi"'), "no message text in the logs");
  });

  it("turns a handler crash into a 500 without details", async () => {
    behaviour = async () => {
      throw new Error("secret detail");
    };
    try {
      const res = await post(valid);
      assert.equal(res.status, 500);
      assert.deepEqual(await errorOf(res), { message: "internal error", type: "server_error", param: null, code: null });
      assert.ok(!JSON.stringify(log.entries).includes("secret detail"));
    } finally {
      behaviour = async (context) => {
        context.res.writeHead(200);
        context.res.end();
      };
    }
  });

  it("tells the handler when the client disconnects", async () => {
    let aborted: Promise<unknown> | undefined;
    behaviour = async (context) => {
      context.res.writeHead(200, { "content-type": "text/event-stream" });
      context.res.write(": started\n\n");
      aborted = once(context.signal, "abort");
      await aborted;
      context.res.end();
    };
    const client = new AbortController();
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(valid),
      signal: client.signal,
    });
    assert.equal(res.status, 200);
    client.abort();
    await assert.rejects(res.text());
    await aborted;
    assert.equal(calls[0]?.signal.aborted, true);
  });
});
