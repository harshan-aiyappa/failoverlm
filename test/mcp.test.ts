/**
 * Tools over MCP, slice M1 (v1.1, ADR 0011): POST /mcp through the gateway,
 * with tenant keys on. The transport checks (key, rate, Origin, size) come
 * before any JSON-RPC; the protocol checks (the 2026-07-28 envelope and the
 * headers that must agree with the body) come from the SDK; then the two
 * read-only tools, filtered per key, and the lock on their definitions.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_BODY_BYTES, createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { ConfigError, parseConfig } from "../src/config.ts";
import type { GatewayConfig, MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMcpEndpoint, McpLockError, MCP_PROTOCOL_VERSION } from "../src/mcp/endpoint.ts";
import { canonicalJson, lockProblems, toolDefinitionHashes, TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import { promptTools } from "../src/mcp/prompt-tools.ts";
import { visibleTools } from "../src/mcp/tools.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createMoney } from "../src/money/money.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import type { TenantKey } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import type { MemoryBudgetStore } from "../src/testing/memory-money.ts";

const ENV = { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" };
const META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
};
const lockFile = async () => JSON.parse(await readFile(new URL(`../${TOOLS_LOCK_FILE}`, import.meta.url), "utf8")) as Record<string, string>;

interface Rpc {
  status: number;
  body: { result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } } & Record<string, unknown>;
  headers: Headers;
}

describe("tools over MCP (M1)", () => {
  let fake: FakeProvider;
  let gateway: Server;
  let base: string;
  let store: MemoryBudgetStore;
  let config: GatewayConfig;
  const log = memoryLogger();
  const keyStore = createMemoryKeyStore();
  const keys: Record<string, string> = {};

  before(async () => {
    fake = await startFakeProvider();
    const free = { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 };
    config = parseConfig(
      {
        providers: { fake: { baseUrl: fake.baseUrl }, cloud: { baseUrl: "https://openrouter.ai/api/v1" } },
        routes: {
          support: { maxOutputTokens: 300, targets: [{ provider: "fake", model: "small" }] },
          private: { localOnly: true, personalData: "send", targets: [{ provider: "fake", model: "small" }] },
          help: { difficulty: { tiers: { fast: "help-fast", strong: "help-strong" } } },
          "help-fast": { maxOutputTokens: 150, targets: [{ provider: "fake", model: "small" }] },
          "help-strong": { maxOutputTokens: 600, deadlineMs: 120_000, targets: [{ provider: "fake", model: "big" }] },
          hosted: { targets: [{ provider: "cloud", model: "some/model:free" }] },
        },
        prices: { "fake/small": free, "fake/big": free, "cloud/some/model:free": free },
        money: {
          shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
          tenants: { acme: { dailyMicros: 1_000_000, features: { search: { dailyMicros: 50_000 } } }, globex: { dailyMicros: 2_000_000 } },
        },
        auth: { cacheMs: 0 },
        mcp: { allowedOrigins: ["http://localhost:5173"], callsPerMinute: 30 },
      },
      ENV,
    );
    store = createMemoryBudgetStore();
    const money = createMoney({ config: config.money as MoneyConfig, store, ledger: createMemoryLedger(), log, now: () => Date.parse("2026-12-29T10:00:00Z") });
    const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money });
    const mcp = await createMcpEndpoint({ config, chat, money, log, lock: await lockFile(), maxBodyBytes: MAX_BODY_BYTES });
    gateway = createGatewayServer({ config, log, chat, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() }, mcp });
    gateway.listen(0, "127.0.0.1");
    await once(gateway, "listening");
    base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    keys.all = (await keyStore.create({ tenant: "acme" })).key;
    keys.support = (await keyStore.create({ tenant: "acme", routes: ["support", "help"] })).key;
    keys.listOnly = (await keyStore.create({ tenant: "globex", tools: ["list_routes"] })).key;
    keys.slow = (await keyStore.create({ tenant: "globex", ratePerMinute: 1 })).key;
    keys.burst = (await keyStore.create({ tenant: "globex" })).key;
  });
  beforeEach(() => {
    store.counters.clear();
  });
  afterEach(() => {
    log.entries.length = 0;
  });
  after(async () => {
    gateway.closeAllConnections();
    gateway.close();
    await fake.close();
  });

  /** One JSON-RPC request, with the headers 2026-07-28 requires unless a test changes them. */
  const rpc = async (
    method: string,
    params: Record<string, unknown> = {},
    options: { key?: string | null; headers?: Record<string, string>; meta?: boolean; raw?: string; modernHeaders?: boolean } = {},
  ): Promise<Rpc> => {
    const key = options.key === undefined ? keys.all : options.key;
    const name = typeof params.name === "string" ? params.name : undefined;
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(options.modernHeaders !== false ? { "mcp-protocol-version": MCP_PROTOCOL_VERSION, "mcp-method": method, ...(name !== undefined ? { "mcp-name": name } : {}) } : {}),
        ...(key !== null ? { authorization: `Bearer ${key}` } : {}),
        ...options.headers,
      },
      body: options.raw ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: options.meta === false ? params : { ...params, _meta: META } }),
    });
    const text = await res.text();
    return { status: res.status, body: (text === "" ? {} : JSON.parse(text)) as Rpc["body"], headers: res.headers };
  };
  const call = (tool: string, args: Record<string, unknown> = {}, options: Parameters<typeof rpc>[2] = {}) => rpc("tools/call", { name: tool, arguments: args }, options);
  const structured = (reply: Rpc) => reply.body.result?.structuredContent as Record<string, unknown>;
  const toolNames = (reply: Rpc) => ((reply.body.result?.tools ?? []) as { name: string }[]).map((tool) => tool.name);

  it("answers server/discover with the one revision it speaks and a fixed tool list", async () => {
    const reply = await rpc("server/discover");
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.result?.supportedVersions, [MCP_PROTOCOL_VERSION]);
    assert.deepEqual(reply.body.result?.capabilities, { tools: { listChanged: false } });
    assert.deepEqual((reply.body.result?._meta as Record<string, unknown>)["io.modelcontextprotocol/serverInfo"], { name: "failoverlm", version: "1.1.0" });
  });

  it("refuses a request without the 2026-07-28 envelope, and 2025-era clients, naming the revision it speaks", async () => {
    // The 2026-07-28 headers, but no _meta in the body.
    const missing = await rpc("tools/list", {}, { meta: false });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error?.code, -32602);
    assert.deepEqual(missing.body.error?.data, { envelope: { missing: ["_meta"] } });
    // A 2025-era client: no envelope and none of the new headers.
    const bare = await rpc("tools/list", {}, { meta: false, modernHeaders: false });
    assert.equal(bare.status, 400);
    assert.equal(bare.body.error?.code, -32022);
    assert.deepEqual(bare.body.error?.data, { supported: [MCP_PROTOCOL_VERSION] });
    const legacy = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "old", version: "1" } }, { meta: false, modernHeaders: false });
    assert.equal(legacy.status, 400);
    assert.deepEqual([legacy.body.error?.code, legacy.body.error?.data], [-32022, { supported: [MCP_PROTOCOL_VERSION], requested: "2025-11-25" }]);
  });

  it("refuses headers that disagree with the body", async () => {
    const version = await rpc("tools/list", {}, { headers: { "mcp-protocol-version": "2025-11-25" } });
    const method = await rpc("tools/list", {}, { headers: { "mcp-method": "tools/call" } });
    const name = await rpc("tools/call", { name: "list_routes", arguments: {} }, { headers: { "mcp-name": "budget_status" } });
    for (const reply of [version, method, name]) {
      assert.equal(reply.status, 400);
      assert.equal(reply.body.error?.code, -32020);
    }
  });

  it("answers an unknown method with 404 and JSON-RPC's method-not-found", async () => {
    const reply = await rpc("resources/list");
    assert.equal(reply.status, 404);
    assert.equal(reply.body.error?.code, -32601);
  });

  it("checks the key before reading any JSON-RPC: 401 without one, or with a bad one", async () => {
    const none = await rpc("tools/list", {}, { key: null, raw: "this is not JSON" });
    assert.equal(none.status, 401);
    assert.equal(none.headers.get("www-authenticate"), 'Bearer realm="failoverlm"');
    const bad = await rpc("tools/list", {}, { key: `flm_live_${"x".repeat(43)}` });
    assert.equal(bad.status, 401);
  });

  it("applies the key's own rate, then MCP's per-key rate, as 429 with Retry-After", async () => {
    assert.equal((await rpc("tools/list", {}, { key: keys.slow })).status, 200);
    const slowed = await rpc("tools/list", {}, { key: keys.slow });
    assert.equal(slowed.status, 429);
    assert.ok(Number(slowed.headers.get("retry-after")) >= 1);
    // callsPerMinute is 30.
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await rpc("server/discover", {}, { key: keys.burst })).status);
    assert.deepEqual([statuses.filter((status) => status === 200).length, statuses.at(-1)], [30, 429]);
  });

  it("refuses a browser Origin that isn't allowed (DNS rebinding), and lets an allowed one and none through", async () => {
    const evil = await rpc("tools/list", {}, { headers: { origin: "http://evil.example" } });
    assert.equal(evil.status, 403);
    assert.equal((evil.body as unknown as { error: { code: string } }).error.code, "origin_not_allowed");
    assert.equal((await rpc("tools/list", {}, { headers: { origin: "http://localhost:5173" } })).status, 200);
    assert.equal((await rpc("tools/list")).status, 200);
  });

  it("refuses a body over the size limit before the SDK sees it", async () => {
    const reply = await rpc("tools/list", {}, { raw: JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) }) });
    assert.equal(reply.status, 413);
  });

  it("refuses GET: the endpoint is stateless and only takes POST", async () => {
    const res = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${keys.all as string}` } });
    assert.equal(res.status, 405);
  });

  it("lists the tools this key may see, in a fixed order", async () => {
    assert.deepEqual(toolNames(await rpc("tools/list")), ["list_routes", "budget_status", "ask"]);
    assert.deepEqual(toolNames(await rpc("tools/list", {}, { key: keys.listOnly })), ["list_routes"]);
    const [listRoutes] = (await rpc("tools/list")).body.result?.tools as { name: string; annotations: unknown; inputSchema: unknown }[];
    assert.deepEqual(listRoutes?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(listRoutes?.inputSchema, { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: {}, additionalProperties: false });
  });

  it("won't call a tool the key can't see: it doesn't exist for that key", async () => {
    const reply = await call("budget_status", {}, { key: keys.listOnly });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.error?.code, -32602);
    assert.match(reply.body.error?.message ?? "", /budget_status not found/);
  });

  it("list_routes shows only the key's routes, with tiers, caps, deadlines and where data may go", async () => {
    const reply = await call("list_routes", {}, { key: keys.support });
    assert.equal(reply.body.result?.isError, undefined);
    assert.deepEqual(structured(reply), {
      routes: [
        { name: "support", maxOutputTokens: 300, deadlineMs: 60_000, localOnly: false, personalData: "redact" },
        { name: "help", maxOutputTokens: 600, deadlineMs: 120_000, localOnly: false, personalData: "redact", tiers: { fast: "help-fast", strong: "help-strong" } },
      ],
    });
    // The text content carries the same value, for clients that don't read structuredContent.
    const content = reply.body.result?.content as { type: string; text: string }[];
    assert.deepEqual(JSON.parse(content[0]?.text ?? "null"), structured(reply));
    const all = structured(await call("list_routes")).routes as { name: string; localOnly: boolean; personalData: string }[];
    assert.deepEqual(all.map((route) => route.name), ["support", "private", "help", "help-fast", "help-strong", "hosted"]);
    assert.deepEqual(all.find((route) => route.name === "private"), { name: "private", maxOutputTokens: 1_024, deadlineMs: 60_000, localOnly: true, personalData: "send" });
  });

  it("budget_status reports the key's tenant, whatever the request says, with features", async () => {
    // Something spent and something held today.
    store.counters.set("fl:budget:2026-12-29:t:acme", { spent: 120_000, held: 30_000 });
    store.counters.set("fl:budget:2026-12-29:f:acme:search", { spent: 40_000, held: 0 });
    const reply = await call("budget_status", {}, { headers: { "x-failoverlm-feature": "search" } });
    assert.deepEqual(structured(reply), {
      tenant: "acme",
      day: "2026-12-29",
      basis: "shadow",
      resetsAt: "2026-12-30T00:00:00.000Z",
      total: { capMicros: 1_000_000, spentMicros: 120_000, heldMicros: 30_000, leftMicros: 850_000 },
      features: [{ feature: "search", capMicros: 50_000, spentMicros: 40_000, heldMicros: 0, leftMicros: 10_000 }],
    });
    // The tenant header may only repeat the key's tenant, as on the HTTP API.
    const other = await call("budget_status", {}, { headers: { "x-failoverlm-tenant": "globex" } });
    assert.equal(other.status, 403);
  });

  it("refuses arguments a tool doesn't define: a smuggled tenant is an error result, not ignored", async () => {
    const reply = await call("budget_status", { tenant: "globex" });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.result?.isError, true);
    assert.match((reply.body.result?.content as { text: string }[])[0]?.text ?? "", /Unrecognized key: "tenant"/);
    assert.equal(reply.body.result?.structuredContent, undefined);
  });

  it("reports an unreachable budget store as an error result the client's model can read", async () => {
    store.down = true;
    try {
      const reply = await call("budget_status");
      assert.equal(reply.body.result?.isError, true);
      assert.deepEqual(JSON.parse((reply.body.result?.content as { text: string }[])[0]?.text ?? "null"), {
        error: { code: "budget_store_unavailable", message: "the budget store can't be reached; try again shortly" },
      });
    } finally {
      store.down = false;
    }
  });

  it("logs the request as kind mcp, and only tools/call counts as service", async () => {
    await rpc("tools/list");
    await call("list_routes");
    const requests = log.entries.filter((entry) => entry.event === "request").map((entry) => entry.fields);
    assert.deepEqual(requests.map((fields) => [fields.path, fields.status]), [
      ["/mcp", 200],
      ["/mcp", 200],
    ]);
  });
});

describe("MCP config and the tools lock", () => {
  const providers = { local: { baseUrl: "http://127.0.0.1:11434/v1" } };
  const routes = { r: { targets: [{ provider: "local", model: "m" }] } };
  const problems = (extra: Record<string, unknown>): string[] => {
    try {
      parseConfig({ providers, routes, ...extra }, ENV);
    } catch (error) {
      if (error instanceof ConfigError) return error.problems;
      throw error;
    }
    return [];
  };

  it("serves every built tool that can work: budget_status only with money", () => {
    const keyless = { payer: { tenant: "default", feature: "unspecified" } };
    assert.deepEqual(visibleTools(parseConfig({ providers, routes, mcp: {} }, ENV), keyless), ["list_routes", "ask"]);
    const scoped = { ...keyless, key: { tools: ["budget_status", "ask"] } as TenantKey };
    const money = { shadowPrice: { id: "ref", inputMicrosPerMTok: 1, outputMicrosPerMTok: 1 }, tenants: {} };
    const prices = { "local/m": { id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 } };
    assert.deepEqual(visibleTools(parseConfig({ providers, routes, prices, money, mcp: {} }, ENV), keyless), ["list_routes", "budget_status", "ask"]);
    assert.deepEqual(visibleTools(parseConfig({ providers, routes, prices, money, mcp: {} }, ENV), scoped), ["budget_status", "ask"]);
    // The config can serve fewer, and a key's list can't add one the config doesn't serve.
    assert.deepEqual(visibleTools(parseConfig({ providers, routes, prices, money, mcp: { tools: ["list_routes", "budget_status"] } }, ENV), scoped), ["budget_status"]);
  });

  it("refuses budget_status without money, a tool listed twice, a tool not built, and an origin with a path", () => {
    assert.deepEqual(problems({ mcp: { tools: ["budget_status"] } }), ["mcp.tools: budget_status needs money (budgets are off, so there is nothing to report)"]);
    assert.deepEqual(problems({ mcp: { tools: ["list_routes", "list_routes"] } }), ["mcp.tools: list_routes listed twice"]);
    assert.equal(problems({ mcp: { tools: ["cost_report"] } }).length, 1);
    assert.deepEqual(problems({ mcp: { allowedOrigins: ["http://localhost:5173/app"] } }), ['mcp.allowedOrigins: "http://localhost:5173/app" is not an origin; give scheme, host and port only, like "http://localhost:5173"']);
  });

  it("refuses MCP beyond this machine without keys, like the rest of the API", () => {
    assert.ok(problems({ server: { host: "0.0.0.0" }, mcp: {} }).some((problem) => problem.startsWith("server.host: 0.0.0.0 can be reached from other machines")));
  });

  it("has a lock that matches every tool definition, prompts/ included (CI fails until a changed definition's lock is reviewed)", async () => {
    const prompts = promptTools(await loadPrompts(fileURLToPath(new URL("../prompts/", import.meta.url))));
    assert.deepEqual(lockProblems(await toolDefinitionHashes(prompts), await lockFile()), []);
    // Without prompts the gateway still starts: the lock may hold tools it can't serve.
    assert.deepEqual(lockProblems(await toolDefinitionHashes(), await lockFile(), { extraAllowed: true }), []);
  });

  it("won't start with a definition the lock doesn't know", async () => {
    const lock = { ...(await lockFile()), list_routes: "0".repeat(64) };
    const config = parseConfig({ providers, routes, mcp: {} }, ENV);
    await assert.rejects(createMcpEndpoint({ config, chat: async () => {}, log: memoryLogger(), lock, maxBodyBytes: MAX_BODY_BYTES }), (error: unknown) => {
      assert.ok(error instanceof McpLockError);
      assert.deepEqual(error.problems, ["list_routes changed since tools.lock.json was written", "review the change, then run npm run tools:lock"]);
      return true;
    });
    assert.deepEqual(lockProblems({ a: "1" }, { b: "2" }), ["a is not in tools.lock.json", "tools.lock.json lists b, which no longer exists", "review the change, then run npm run tools:lock"]);
  });

  it("hashes definitions with keys in order, so the same definition hashes the same", () => {
    assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: undefined, e: null }] }), '{"a":[{"d":2,"e":null}],"b":1}');
  });
});
