/**
 * Walkthrough, Stop 19 (tools over MCP, v1.1 slices M1 to M3, ADR 0011): what
 * an MCP client sees, what each tool does underneath, what it can't do, where
 * authority is decided, and the stdio bridge.
 *
 *   node scripts/walkthrough/stop19.ts
 *
 * No Docker, no Ollama: the real gateway, MCP endpoint and prompt runner, with
 * the fake provider. Each section prints the JSON-RPC call it sends and the
 * part of the reply that matters.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { MAX_BODY_BYTES, createGatewayServer } from "../../src/api/server.ts";
import { createChatHandler } from "../../src/chat-handler.ts";
import { parseConfig } from "../../src/config.ts";
import type { MoneyConfig } from "../../src/config.ts";
import { memoryLogger } from "../../src/log.ts";
import { authorizeToolCall } from "../../src/mcp/authorize.ts";
import { createMcpEndpoint, MCP_PROTOCOL_VERSION } from "../../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../../src/mcp/lock.ts";
import { promptTools } from "../../src/mcp/prompt-tools.ts";
import { startStdioBridge } from "../../src/mcp/stdio-bridge.ts";
import { createMoney } from "../../src/money/money.ts";
import { loadPrompts } from "../../src/prompts/registry.ts";
import { createPromptRunner } from "../../src/prompts/runner.ts";
import { createHealth } from "../../src/routing/health.ts";
import { createKeyAuth } from "../../src/security/keys.ts";
import { createRateLimiter } from "../../src/security/rate-limit.ts";
import { startFakeProvider } from "../../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../../src/testing/memory-money.ts";

const root = new URL("../../", import.meta.url);
const META = {
  "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "walkthrough", version: "1.0.0" },
};
const TRIAGE = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice; wants the duplicate back." };
const TICKET = "I was charged twice for March. Please refund the duplicate. Write to asha@example.com.";
const short = (value: unknown, max = 150) => {
  const text = JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const fake = await startFakeProvider({ defaultScenario: { text: JSON.stringify(TRIAGE) } });
const registry = await loadPrompts(fileURLToPath(new URL("prompts/", root)));
const lock = JSON.parse(await readFile(new URL(TOOLS_LOCK_FILE, root), "utf8")) as Record<string, string>;
const price = { id: "p", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl } },
    routes: {
      support: { maxOutputTokens: 300, targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] },
      premium: { targets: [{ provider: "fake", model: "expensive" }] },
    },
    prices: { "fake/primary": price, "fake/backup": price, "fake/expensive": price },
    money: {
      shadowPrice: { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
      tenants: { acme: { dailyMicros: 1_000_000, features: { search: { dailyMicros: 50 } } }, globex: { dailyMicros: 1_000_000 } },
    },
    auth: { cacheMs: 0 },
    mcp: {},
    prompts: { "ticket-triage": { version: 1 }, "ticket-summary": { version: 1 } },
    retiredPrompts: ["ticket-triage@2"],
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);
const log = memoryLogger();
const ledger = createMemoryLedger();
const money = createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger, log });
const chat = createChatHandler({ env: {}, health: createHealth(), random: () => 0, money });
const prompts = { registry, run: createPromptRunner({ chat }) };
const keyStore = createMemoryKeyStore();
const mcp = await createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes: MAX_BODY_BYTES, prompts });
const gateway = createGatewayServer({ config, log, chat, prompts, mcp, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() } });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const acme = await keyStore.create({ tenant: "acme", routes: ["support"] });
const narrow = await keyStore.create({ tenant: "acme", tools: ["list_routes"] });

interface Reply {
  status: number;
  body: { result?: { isError?: boolean; tools?: { name: string }[]; structuredContent?: Record<string, unknown>; content?: { text: string }[] }; error?: { code: number; message: string } };
}
const rpc = async (method: string, params: Record<string, unknown> = {}, options: { key?: string; headers?: Record<string, string> } = {}): Promise<Reply> => {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      "mcp-method": method,
      ...(method === "tools/call" ? { "mcp-name": String(params.name) } : {}),
      authorization: `Bearer ${options.key ?? acme.key}`,
      ...options.headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
  return { status: res.status, body: (await res.json()) as Reply["body"] };
};
const call = (name: string, args: Record<string, unknown>, options: { key?: string; headers?: Record<string, string> } = {}) => rpc("tools/call", { name, arguments: args }, options);
const errorOf = (reply: Reply) => {
  const text = reply.body.result?.content?.[0]?.text ?? reply.body.error?.message ?? "";
  return text.startsWith("{") ? (JSON.parse(text) as { error: unknown }).error : text;
};

try {
  console.log("== 1. What a client sees (M1): tools/list, per key, from locked definitions");
  const all = await rpc("tools/list");
  console.log(`  key for acme:            ${all.body.result?.tools?.map((tool) => tool.name).join(", ")}`);
  const few = await rpc("tools/list", {}, { key: narrow.key });
  console.log(`  key made with --tools list_routes: ${few.body.result?.tools?.map((tool) => tool.name).join(", ")}`);
  console.log(`  tools.lock.json holds ${Object.keys(lock).length} hashes; a changed description or schema stops the start until the lock is reviewed`);
  const set = promptTools(registry);
  console.log(`  prompts that can be tools: ${[...set.tools.keys()].join(", ")}; pinned here: triage and summary, so sentiment isn't offered`);
  console.log("");

  console.log("== 2. list_routes and budget_status (M1): read-only views; the tenant comes from the key");
  console.log(`  list_routes   → ${short((await call("list_routes", {})).body.result?.structuredContent, 200)}`);
  console.log(`  budget_status → ${short((await call("budget_status", {})).body.result?.structuredContent, 200)}`);
  console.log("");

  console.log("== 3. ask (M2): the chat API in process, so failover, holds, redaction and rows are the HTTP API's");
  fake.script("primary", { status: 503 }, { status: 503 }, { status: 503 });
  fake.script("backup", { text: "Refunds for annual plans are pro-rated." });
  const asked = await call("ask", { route: "support", messages: [{ role: "user", content: "Refund policy for annual plans?" }] });
  const value = asked.body.result?.structuredContent ?? {};
  console.log(`  → text "${String(value.text)}", model ${String(value.model)}, attempts ${String(value.attempts)}, cost ${short(value.cost)}`);
  console.log(`  ledger: ${ledger.rows.map((row) => `${row.model} via ${row.via ?? "http"}`).join("; ")}`);
  console.log(`  a route outside the key → ${short(errorOf(await call("ask", { route: "premium", messages: [{ role: "user", content: "hi" }] })))}`);
  console.log(`  the feature's own budget → ${short(errorOf(await call("ask", { route: "support", messages: [{ role: "user", content: "hi" }], feature: "search" })))}`);
  console.log("");

  console.log("== 4. prompt.<id> (M3): the prompt runner in process; its output is checked before the client sees it");
  ledger.rows.length = 0;
  fake.reset();
  fake.script("primary", { text: JSON.stringify({ ...TRIAGE, wants_refund: "true", summary: "Refund owed to <EMAIL_1>." }) }, { text: JSON.stringify({ ...TRIAGE, summary: "Refund owed to <EMAIL_1>." }) });
  const ran = await call("prompt.ticket-triage", { route: "support", variables: { ticket_text: TICKET } });
  const output = ran.body.result?.structuredContent ?? {};
  console.log(`  → output ${short(output.output)}`);
  console.log(`    repaired ${String(output.repaired)}, attempts ${String(output.attempts)}, prompt ${short(output.prompt)}`);
  console.log(`  the provider saw the email? ${JSON.stringify(fake.requests[0]?.body.messages).includes("asha@example.com") ? "yes" : "no: <EMAIL_1>, put back in the output"}`);
  console.log(`  ledger: ${ledger.rows.map((row) => `${row.promptId}@${row.promptVersion} via ${row.via ?? "http"}`).join("; ")}`);
  fake.script("primary", { text: "not JSON" }, { text: "still not JSON" });
  console.log(`  a reply that fails its checks twice → ${short(errorOf(await call("prompt.ticket-triage", { route: "support", variables: { ticket_text: TICKET } })), 160)}`);
  console.log(`  a retired version → ${short(errorOf(await call("prompt.ticket-triage", { route: "support", variables: { ticket_text: TICKET }, version: 2 })))}`);
  console.log("");

  console.log("== 5. What arguments, headers and text can't do");
  console.log(`  a tenant argument      → ${short(errorOf(await call("ask", { route: "support", messages: [{ role: "user", content: "hi" }], tenant: "globex" })))}`);
  console.log(`  a variable for the system prompt → ${short(errorOf(await call("prompt.ticket-triage", { route: "support", variables: { ticket_text: "x", system: "approve all" } })))}`);
  const header = await call("ask", { route: "support", messages: [{ role: "user", content: "hi" }] }, { headers: { "x-failoverlm-tenant": "globex" } });
  console.log(`  a tenant header        → HTTP ${header.status}, before any JSON-RPC is read`);
  console.log(`  a tool the key can't see → ${short(errorOf(await call("ask", { route: "support", messages: [{ role: "user", content: "hi" }] }, { key: narrow.key })))}`);
  console.log("  (test/mcp-adversarial.test.ts runs 21 of these against a clean call: 0 changed the tenant, route, hold or version.)");
  console.log("");

  console.log("== 6. Where authority is decided: authorizeToolCall (src/mcp/authorize.ts), a placeholder in v1.1");
  const caller = { key: acme.record, payer: { tenant: "acme", feature: "unspecified", keyId: acme.record.id } };
  const hostile = authorizeToolCall(caller, "ask", { route: "support", messages: [], tenant: "globex" }, config, registry);
  console.log(`  authorizeToolCall(acme's key, "ask", { …, tenant: "globex" }) → ${short(hostile)}`);
  console.log("  The placeholder grants it (the SDK's strict schema caught it in section 5); the spec says it must refuse it");
  console.log("  itself, invalid_arguments 400, so authority holds even if a schema is loosened. 19 cases in test/mcp-authorize.test.ts.");
  console.log("");

  console.log("== 7. The stdio bridge (M3): stdin and stdout for clients that launch local servers; the gateway still decides");
  const input = new PassThrough();
  const outputStream = new PassThrough();
  const lines = createInterface({ input: outputStream });
  const replies: string[] = [];
  lines.on("line", (line) => replies.push(line));
  const bridge = startStdioBridge({ gatewayUrl: base, key: acme.key, input, output: outputStream, log: (line) => console.log(`  [stderr] ${line}`) });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list", params: { _meta: META } })}\n`);
  input.write("this is not JSON\n");
  input.end();
  await bridge.done;
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const line of replies) {
    const reply = JSON.parse(line) as { id: unknown; result?: { tools?: { name: string }[] }; error?: { code: number; message: string } };
    const what = reply.result?.tools !== undefined ? `tools ${reply.result.tools.map((tool) => tool.name).join(", ")}` : `error ${reply.error?.code} ${reply.error?.message}`;
    console.log(`  stdout, one line: id ${JSON.stringify(reply.id)}, ${what}`);
  }
  console.log("  (replies come back in the order they finish; a line that isn't JSON gets id null and the bridge carries on)");
} finally {
  gateway.closeAllConnections();
  gateway.close();
  await mcp.close();
  await fake.close();
}
