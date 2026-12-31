/**
 * tools.lock.json: the hash of every tool definition the gateway can serve
 * (ADR 0011, decision 8). A client approves a tool by what tools/list showed
 * it; if a description or a schema changes, the hash changes, the gateway
 * won't start and CI fails until the lock is updated in a reviewed change.
 * That is our side of the "rug pull" defence: a definition can't drift under
 * a client that already trusts it.
 *
 * The hash is of the definition exactly as tools/list sends it (name, title,
 * description, schemas, annotations), with object keys sorted, so it covers
 * whatever the SDK turns the schemas into as well.
 *
 * The lock covers the built-in tools and one `prompt.<id>` for every prompt in
 * prompts/ that can be a tool (src/mcp/prompt-tools.ts). A prompt tool's
 * definition names no version, so releasing a version with the same variables
 * and output leaves the lock alone; changing either changes it.
 */
import { createHash } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { MCP_TOOLS } from "../config.ts";
import { NO_PROMPT_TOOLS } from "./prompt-tools.ts";
import type { PromptToolSet } from "./prompt-tools.ts";
import { registerTools } from "./tools.ts";
import type { ToolResult } from "./tools.ts";

export const TOOLS_LOCK_FILE = "tools.lock.json";

/** JSON with every object's keys in order, so the same definition always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Every tool's definition as a client would see it, from a tools/list answered in process: the built-ins and the given prompts'. */
export async function toolDefinitions(prompts: PromptToolSet = NO_PROMPT_TOOLS): Promise<Record<string, unknown>[]> {
  const silent = {};
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "failoverlm-lock", version: "0" }, { capabilities: { tools: { listChanged: false } }, logger: silent });
      const refuse = async (): Promise<ToolResult> => ({ content: [], isError: true });
      registerTools(server, [...MCP_TOOLS, ...prompts.tools.keys()], { list_routes: refuse, budget_status: refuse, ask: refuse, prompt: refuse }, prompts);
      return server;
    },
    { legacy: "reject", responseMode: "json", logger: silent },
  );
  try {
    const response = await handler.fetch(
      new Request("http://failoverlm/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "lock", version: "0" } } },
        }),
      }),
    );
    const reply = (await response.json()) as { result?: { tools?: Record<string, unknown>[] }; error?: { message?: string } };
    if (reply.result?.tools === undefined) throw new Error(`tools/list failed while hashing tools: ${reply.error?.message ?? response.status}`);
    return reply.result.tools;
  } finally {
    await handler.close();
  }
}

/** The lock's contents for the current definitions: tool name → sha256 of its canonical definition. */
export async function toolDefinitionHashes(prompts: PromptToolSet = NO_PROMPT_TOOLS): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const definition of await toolDefinitions(prompts)) {
    hashes[String(definition.name)] = createHash("sha256").update(canonicalJson(definition)).digest("hex");
  }
  return hashes;
}

/**
 * What differs between the current definitions and the lock; empty when they agree. With
 * `extraAllowed` (the gateway at startup), entries for tools it can't serve are fine.
 */
export function lockProblems(current: Readonly<Record<string, string>>, lock: Readonly<Record<string, string>>, { extraAllowed = false } = {}): string[] {
  const problems: string[] = [];
  for (const [tool, hash] of Object.entries(current)) {
    if (!Object.hasOwn(lock, tool)) problems.push(`${tool} is not in ${TOOLS_LOCK_FILE}`);
    else if (lock[tool] !== hash) problems.push(`${tool} changed since ${TOOLS_LOCK_FILE} was written`);
  }
  for (const tool of Object.keys(lock)) {
    if (!extraAllowed && !Object.hasOwn(current, tool)) problems.push(`${TOOLS_LOCK_FILE} lists ${tool}, which no longer exists`);
  }
  if (problems.length > 0) problems.push("review the change, then run npm run tools:lock");
  return problems;
}
