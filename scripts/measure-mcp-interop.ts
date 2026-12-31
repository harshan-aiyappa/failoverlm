/**
 * Interop (v1.1 slice M4, ADR 0011): the official MCP TypeScript client, SDK v2, against FailoverLM's
 * /mcp, over Streamable HTTP and through the stdio bridge. It lists the tools and calls every one, with
 * the client in each of two negotiation modes: its default ("legacy", the 2025 initialize handshake),
 * which /mcp refuses with -32022 and the versions it speaks, and "auto" (probe with server/discover,
 * then 2026-07-28).
 *
 * The client is not a dependency of this repo. Install it anywhere and point at it:
 *
 *   npm install --prefix ../mcp-client --ignore-scripts @modelcontextprotocol/client@2.6.0
 *   npm run measure:mcp-interop -- --client-dir ../mcp-client
 *
 * The real gateway, MCP endpoint and prompt runner run in this process with the fake provider; the
 * stdio bridge runs as its own process (scripts/mcp-stdio.ts), as a client would launch it. The run is
 * saved as a dated record in docs/measurements/<date>-mcp-interop.md.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MAX_BODY_BYTES, createGatewayServer } from "../src/api/server.ts";
import { createChatHandler } from "../src/chat-handler.ts";
import { parseConfig } from "../src/config.ts";
import type { MoneyConfig } from "../src/config.ts";
import { memoryLogger } from "../src/log.ts";
import { createMcpEndpoint, MCP_PROTOCOL_VERSION } from "../src/mcp/endpoint.ts";
import { TOOLS_LOCK_FILE } from "../src/mcp/lock.ts";
import { createMoney } from "../src/money/money.ts";
import { loadPrompts } from "../src/prompts/registry.ts";
import { createPromptRunner } from "../src/prompts/runner.ts";
import { createHealth } from "../src/routing/health.ts";
import { createKeyAuth } from "../src/security/keys.ts";
import { createRateLimiter } from "../src/security/rate-limit.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import { createMemoryKeyStore } from "../src/testing/memory-keys.ts";
import { createMemoryBudgetStore, createMemoryLedger } from "../src/testing/memory-money.ts";
import { createReport, writeRecord } from "./measure-record.ts";

const { values } = parseArgs({ options: { "client-dir": { type: "string" } } });
const clientDir = values["client-dir"];
if (clientDir === undefined) throw new Error("--client-dir: where @modelcontextprotocol/client is installed (see the header of this file)");

/** The few parts of the client this check uses. */
interface ToolResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
}
interface McpClient {
  connect(transport: unknown): Promise<void>;
  listTools(): Promise<{ tools: { name: string }[] }>;
  callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<ToolResult>;
  close(): Promise<void>;
}
interface ClientModule {
  Client: new (info: { name: string; version: string }, options?: { versionNegotiation?: { mode: "legacy" | "auto" } }) => McpClient;
  StreamableHTTPClientTransport: new (url: URL, options: { requestInit: { headers: Record<string, string> } }) => unknown;
}
interface StdioModule {
  StdioClientTransport: new (params: { command: string; args: string[]; env: Record<string, string>; stderr?: "ignore" | "inherit" | "pipe" }) => unknown;
}
const dist = join(clientDir, "node_modules/@modelcontextprotocol/client/dist");
const sdk = (await import(pathToFileURL(join(dist, "index.mjs")).href)) as ClientModule;
const stdio = (await import(pathToFileURL(join(dist, "stdio.mjs")).href)) as StdioModule;
const clientVersion = (JSON.parse(await readFile(join(dist, "../package.json"), "utf8")) as { version: string }).version;

const root = new URL("../", import.meta.url);
const TRIAGE = { category: "billing", priority: "high", wants_refund: true, summary: "Charged twice; wants the duplicate back." };
const fake = await startFakeProvider();
const registry = await loadPrompts(fileURLToPath(new URL("prompts/", root)));
const lock = JSON.parse(await readFile(new URL(TOOLS_LOCK_FILE, root), "utf8")) as Record<string, string>;
const price = { id: "fake-paid", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 };
const config = parseConfig(
  {
    providers: { fake: { baseUrl: fake.baseUrl } },
    routes: { support: { maxOutputTokens: 300, targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] } },
    prices: { "fake/primary": price, "fake/backup": price },
    money: { shadowPrice: { id: "shadow", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 }, tenants: { acme: { dailyMicros: 1_000_000 } } },
    auth: { cacheMs: 0 },
    mcp: {},
    prompts: { "ticket-triage": { version: 1 }, "ticket-summary": { version: 1 } },
  },
  { FAILOVERLM_VALKEY_URL: "redis://unused", FAILOVERLM_DATABASE_URL: "postgres://unused" },
);
const log = memoryLogger();
const money = createMoney({ config: config.money as MoneyConfig, store: createMemoryBudgetStore(), ledger: createMemoryLedger(), log });
const chat = createChatHandler({ env: {}, health: createHealth(), money });
const prompts = { registry, run: createPromptRunner({ chat }) };
const keyStore = createMemoryKeyStore();
const mcp = await createMcpEndpoint({ config, chat, money, log, lock, maxBodyBytes: MAX_BODY_BYTES, prompts });
const gateway = createGatewayServer({ config, log, chat, prompts, mcp, auth: { keys: createKeyAuth({ store: keyStore, cacheMs: 0 }), limiter: createRateLimiter() } });
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const { key } = await keyStore.create({ tenant: "acme", routes: ["support"] });

/** Valid arguments for each tool, and the fake's answer it needs. */
const CALLS: Record<string, { args: Record<string, unknown>; answer?: string }> = {
  list_routes: { args: {} },
  budget_status: { args: {} },
  ask: { args: { route: "support", messages: [{ role: "user", content: "What is the refund policy for annual plans?" }] } },
  "prompt.ticket-triage": { args: { route: "support", variables: { ticket_text: "I was charged twice for March. Please refund the duplicate." } }, answer: JSON.stringify(TRIAGE) },
  "prompt.ticket-summary": { args: { route: "support", variables: { ticket_text: "I was charged twice for March. Please refund the duplicate." } }, answer: "Charged twice for March; wants the duplicate refunded." },
};

const report = createReport();
report.say(`The official MCP TypeScript client, @modelcontextprotocol/client ${clientVersion} (SDK v2), against /mcp (protocol ${MCP_PROTOCOL_VERSION}); Node ${process.version}.`);
report.say("");
report.say("| Client mode | Transport | Connected | Tools listed | Tool calls | Errors |");
report.say("|---|---|---|---|---|---|");
const problems: string[] = [];
const transports: { name: string; make: () => unknown }[] = [
  { name: "Streamable HTTP", make: () => new sdk.StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }) },
  {
    name: "stdio, through the bridge",
    make: () =>
      new stdio.StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("scripts/mcp-stdio.ts", root))],
        env: { PATH: process.env.PATH ?? "", FAILOVERLM_GATEWAY_URL: base, FAILOVERLM_KEY: key },
        stderr: "ignore",
      }),
  },
];
try {
  for (const mode of ["legacy", "auto"] as const) for (const transport of transports) {
    const client = new sdk.Client({ name: "failoverlm-interop", version: "1.0.0" }, { versionNegotiation: { mode } });
    const label = `${mode}, ${transport.name}`;
    let connected = false;
    let listed: string[] = [];
    let calls = 0;
    let errors = 0;
    try {
      await client.connect(transport.make());
      connected = true;
      listed = (await client.listTools()).tools.map((tool) => tool.name);
      for (const name of listed) {
        const call = CALLS[name];
        if (call === undefined) {
          problems.push(`${label}: no arguments written for ${name}`);
          errors += 1;
          continue;
        }
        fake.reset();
        if (call.answer !== undefined) fake.script("primary", { text: call.answer });
        calls += 1;
        try {
          const result = await client.callTool({ name, arguments: call.args });
          if (result.isError === true) {
            errors += 1;
            problems.push(`${label}: ${name} returned an error: ${result.content?.[0]?.text ?? "?"}`);
          }
        } catch (error) {
          errors += 1;
          problems.push(`${label}: ${name} threw: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      errors += 1;
    } finally {
      await client.close().catch(() => undefined);
    }
    report.say(`| ${mode === "legacy" ? "default (legacy)" : "auto"} | ${transport.name} | ${connected ? "yes" : "no"} | ${listed.length === 0 ? "0" : `${listed.length}: ${listed.join(", ")}`} | ${calls} | **${errors}** |`);
  }
  report.say("");
  report.say(problems.length === 0 ? "Every listed tool was called with valid arguments and answered without an error." : "What went wrong:");
  for (const problem of problems) report.say(`- ${problem}`);
  report.say("");
  report.say("The client's default mode speaks only the 2025 handshake, and /mcp serves 2026-07-28 only (ADR 0011, `legacy: \"reject\"`), so a client left on its default can't connect; one set to `versionNegotiation: { mode: \"auto\" }` (or pinned to 2026-07-28) can.");
  report.say("");
  report.say("Not checked: MCP Inspector, and clients in other languages.");
  const path = await writeRecord("mcp-interop", "Tools over MCP: interop with the SDK v2 client", report.lines);
  console.log(`\nrecord: ${path}`);
} finally {
  gateway.close();
  await fake.close();
}
