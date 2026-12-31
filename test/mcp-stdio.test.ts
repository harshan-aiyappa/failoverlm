/**
 * The stdio bridge (v1.1, slice M3, ADR 0011 decision 15): MCP over a
 * process's stdin and stdout, forwarded to the gateway's POST /mcp with the
 * key from the environment. The bridge decides nothing, so the checks are
 * about the forwarding: one line per message, the headers derived from the
 * message, HTTP refusals turned into JSON-RPC errors, cancellation, an
 * unreachable gateway, and shutting down. Then the script itself, spawned as
 * a client would launch it.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, describe, it } from "node:test";
import { MAX_BODY_BYTES, createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { GatewayConfig, MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMcpEndpoint, MCP_PROTOCOL_VERSION } from "../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import { GATEWAY_REFUSED, startStdioBridge } from "../src/mcp/stdio-bridge.ts";
import type { StdioBridge } from "../src/mcp/stdio-bridge.ts";
import { createMoney } from "../src/money/money.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { DEFAULT_TEXT, startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryBudgetStore, MemoryLedger } from "../src/testing/memory-money.ts";

const META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "stdio-client", version: "1.0.0" },
};
const QUESTION = [{ role: "user", content: "Where is my refund for order 1234?" }];
const SCRIPT = fileURLToPath(new URL("../scripts/mcp-stdio.ts", import.meta.url));

interface Gateway {
  url: string;
  key: string;
  ledger: MemoryLedger;
  store: MemoryBudgetStore;
}

interface Reply {
  id?: unknown;
  result?: { isError?: boolean; tools?: { name: string }[]; structuredContent?: Record<string, unknown> };
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

/** A bridge on in-memory streams: what the client would write, and every line it would read. */
interface Client {
  bridge: StdioBridge;
  input: PassThrough;
  lines: string[];
  logs: string[];
  send(message: unknown): void;
  /** The next reply line, parsed. */
  next(): Promise<Reply>;
}

const request = (id: number, method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } });
const askCall = (id: number, args: Record<string, unknown> = { route: "support", messages: QUESTION }) => request(id, "tools/call", { name: "ask", arguments: args });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the stdio bridge (M3)", () => {
  let fake: FakeProvider;
  let config: GatewayConfig;
  let lock: Record<string, string>;
  const servers: Server[] = [];

  before(async () => {
    fake = await startFakeProvider();
    lock = JSON.parse(await readFile(new URL(`../${TOOLS_LOCK_FILE}`, import.meta.url), "utf8")) as Record<string, string>;
    const price = { id: "p", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 };
    config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl } },
        routes: { support: { maxOutputTokens: 300, targets: [{ provider: "fake", model: "primary" }] } },
        prices: { "fake/primary": price },
        money: { shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: { acme: { dailyMicros: 1_000_000 } } },
        auth: { cacheMs: 0 },
        mcp: {},
      },
      { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
    );
  });
  afterEach(() => {
    fake.reset();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });
  after(async () => {
    await fake.close();
  });

  const gateway = async (): Promise<Gateway> => {
    const log = memoryLogger();
    const store = createMemoryBudgetStore();
    const ledger = createMemoryLedger();
    const money = createMoney({ config: config.money as MoneyConfig, store, ledger, log });
    const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money });
    const keyStore = createMemoryKeyStore();
    const mcp = await createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes: MAX_BODY_BYTES });
    const server = createGatewayServer({ config, log, chat, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() }, mcp });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: (await keyStore.create({ tenant: "acme" })).key, ledger, store };
  };

  const client = (gatewayUrl: string, key: string | undefined): Client => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    const logs: string[] = [];
    const waiting: ((line: string) => void)[] = [];
    const queued: string[] = [];
    createInterface({ input: output }).on("line", (line) => {
      lines.push(line);
      const take = waiting.shift();
      if (take !== undefined) take(line);
      else queued.push(line);
    });
    const bridge = startStdioBridge({ gatewayUrl, ...(key !== undefined ? { key } : {}), input, output, log: (line) => logs.push(line) });
    return {
      bridge,
      input,
      lines,
      logs,
      send: (message) => input.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`),
      next: async () => {
        const line = queued.shift() ?? (await new Promise<string>((resolve) => waiting.push(resolve)));
        return JSON.parse(line) as Reply;
      },
    };
  };

  it("forwards tools/list and tools/call with the key: one reply line each, charged to the key's tenant", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    c.send(request(1, "tools/list"));
    const listed = await c.next();
    assert.equal(listed.id, 1);
    assert.deepEqual(listed.result?.tools?.map((tool) => tool.name), ["list_routes", "budget_status", "ask"]);
    c.send(askCall(2));
    const asked = await c.next();
    assert.deepEqual([asked.id, asked.result?.structuredContent?.text], [2, DEFAULT_TEXT]);
    assert.deepEqual([on.ledger.rows[0]?.tenant, on.ledger.rows[0]?.via], ["acme", "mcp:ask"]);
    c.bridge.stop();
  });

  it("derives the headers from the message, so a message that fails over HTTP fails the same way here", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    // No _meta, so no MCP-Protocol-Version header either: a 2025-era client, refused with the versions it speaks, as over HTTP.
    c.send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    const refused = await c.next();
    assert.deepEqual([refused.id, refused.error?.code, refused.error?.data], [3, -32022, { supported: [MCP_PROTOCOL_VERSION] }]);
    // An unknown method: the gateway's JSON-RPC error, passed on as it came.
    c.send(request(4, "resources/list"));
    assert.deepEqual([(await c.next()).error?.code], [-32601]);
    c.bridge.stop();
  });

  it("turns a refusal before any JSON-RPC into -32000 with the HTTP status and code", async () => {
    const on = await gateway();
    const c = client(on.url, `flm_live_${"x".repeat(43)}`);
    c.send(request(5, "tools/list"));
    const reply = await c.next();
    assert.deepEqual([reply.id, reply.error?.code, reply.error?.data?.status], [5, GATEWAY_REFUSED, 401]);
    assert.equal(typeof reply.error?.message, "string");
    c.bridge.stop();
  });

  it("answers a line that isn't JSON with a parse error, id null, and keeps going", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    c.send("{ this is not JSON");
    const bad = await c.next();
    assert.deepEqual([bad.id, bad.error?.code], [null, -32700]);
    c.send(request(6, "tools/list"));
    assert.equal((await c.next()).id, 6);
    c.bridge.stop();
  });

  it("stops a call on notifications/cancelled: no reply for it, the hold freed, no row", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    fake.script("primary", { firstTokenDelayMs: 5_000 });
    c.send(askCall(7));
    for (let i = 0; i < 300 && fake.requests.length === 0; i++) await sleep(10);
    assert.equal(fake.requests.length, 1);
    c.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "the user moved on" } });
    for (let i = 0; i < 300 && ![...on.store.counters.values()].every((counter) => counter.held === 0); i++) await sleep(10);
    assert.ok([...on.store.counters.values()].every((counter) => counter.held === 0), "the hold was freed");
    await sleep(100);
    assert.deepEqual(c.lines, [], "no reply for a cancelled request");
    assert.equal(on.ledger.rows.length, 0);
    c.bridge.stop();
  });

  it("writes nothing for a notification", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    c.send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "t", progress: 1, _meta: META } });
    c.send(request(8, "tools/list"));
    assert.equal((await c.next()).id, 8);
    assert.equal(c.lines.length, 1);
    c.bridge.stop();
  });

  it("says when the gateway is unreachable, on stdout as -32000 and on stderr, never with the key", async () => {
    const c = client("http://127.0.0.1:1", "flm_live_secretsecretsecret");
    c.send(request(9, "tools/list"));
    const reply = await c.next();
    assert.deepEqual([reply.id, reply.error?.code, reply.error?.data], [9, GATEWAY_REFUSED, { status: 0, code: "gateway_unreachable" }]);
    assert.ok(c.logs.some((line) => /unreachable/.test(line)));
    assert.ok(![...c.logs, ...c.lines].some((line) => line.includes("secretsecret")));
    c.bridge.stop();
  });

  it("when stdin ends, lets running calls finish and writes their replies before it is done", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    fake.script("primary", { tokenDelayMs: 20 });
    c.send(askCall(10));
    c.input.end();
    await c.bridge.done;
    await sleep(10);
    assert.equal(c.lines.length, 1);
    assert.equal((JSON.parse(c.lines[0] ?? "{}") as Reply).result?.structuredContent?.text, DEFAULT_TEXT);
  });

  it("stop() aborts running calls and writes nothing more", async () => {
    const on = await gateway();
    const c = client(on.url, on.key);
    fake.script("primary", { firstTokenDelayMs: 5_000 });
    c.send(askCall(11));
    for (let i = 0; i < 300 && fake.requests.length === 0; i++) await sleep(10);
    c.bridge.stop();
    await c.bridge.done;
    await sleep(100);
    assert.deepEqual(c.lines, []);
  });

  describe("the script, as a client launches it", () => {
    const launch = (env: Record<string, string>) => {
      const child = spawn(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const exited = once(child, "exit").then(([code]) => code as number | null);
      return { child, exited, out: () => stdout, err: () => stderr };
    };

    it("refuses plain http to another machine, and bad settings, before reading anything", async () => {
      const settings: Record<string, string>[] = [{ FAILOVERLM_GATEWAY_URL: "http://gateway.example.com" }, { FAILOVERLM_GATEWAY_URL: "ftp://127.0.0.1" }, { FAILOVERLM_FEATURE: "Not A Name" }];
      for (const env of settings) {
        const run = launch({ ...env, FAILOVERLM_KEY: "flm_live_secretsecretsecret" });
        run.child.stdin.end();
        assert.equal(await run.exited, 2, JSON.stringify(env));
        assert.equal(run.out(), "", "nothing on stdout but MCP");
        assert.match(run.err(), /failoverlm mcp bridge: /);
        assert.ok(!run.err().includes("secretsecret"));
      }
    });

    it("answers one line with one line, and exits 0 when stdin closes", async () => {
      const on = await gateway();
      const run = launch({ FAILOVERLM_GATEWAY_URL: on.url, FAILOVERLM_KEY: on.key });
      run.child.stdin.write(`${JSON.stringify(request(12, "tools/list"))}\n`);
      for (let i = 0; i < 500 && !run.out().includes("\n"); i++) await sleep(10);
      run.child.stdin.end();
      assert.equal(await run.exited, 0);
      const lines = run.out().trimEnd().split("\n");
      assert.equal(lines.length, 1);
      assert.equal((JSON.parse(lines[0] ?? "{}") as Reply).id, 12);
      assert.match(run.err(), /forwarding to http:\/\/127\.0\.0\.1:\d+\/mcp with a tenant key/);
      assert.ok(!run.err().includes(on.key) && !run.out().includes(on.key));
    });
  });
});
