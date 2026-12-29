/**
 * The MCP tools (v1.1, ADR 0011): each one a thin view over something the
 * gateway already does, so none of them adds authority.
 *
 * - list_routes: the routes this key may use.
 * - budget_status: today's budget for the key's tenant. The tenant comes from
 *   the key (or, with keys off, the tenant header), never from an argument.
 *
 * Every input schema is strict, so an argument the tool doesn't define (a
 * `tenant`, a `targets`) is refused rather than ignored. Definitions are
 * static: what a client approved can't change without a reviewed change to
 * tools.lock.json (src/mcp/lock.ts).
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MCP_TOOLS, resolveRoute, routeNames } from "../config.ts";
import type { GatewayConfig, McpToolName } from "../config.ts";
import type { Money, Payer } from "../money/money.ts";
import type { TenantKey } from "../security/keys.ts";

/** Who is calling: their key (with keys on) and who pays. Set by the server, never by the client. */
export interface Caller {
  key?: TenantKey;
  payer: Payer;
}

/** A tool's result as the SDK takes it. `structuredContent` matches the tool's output schema; errors carry none. */
export type ToolResult =
  | { content: { type: "text"; text: string }[]; structuredContent: Record<string, unknown>; isError?: false }
  | { content: { type: "text"; text: string }[]; isError: true };

const ScopeBalanceSchema = z.strictObject({
  capMicros: z.number().int(),
  spentMicros: z.number().int(),
  heldMicros: z.number().int(),
  leftMicros: z.number().int(),
});

/** The definitions, in the order tools/list shows them. Changing any of this changes tools.lock.json. */
export const TOOL_DEFINITIONS = {
  list_routes: {
    title: "List routes",
    description:
      "The routes this key may use, by name: each one's output cap in tokens, its deadline in milliseconds, whether every model " +
      "it can reach runs on the gateway's own machine (localOnly), and whether personal data is redacted before a model sees it. " +
      "A route with tiers picks its fast or strong tier per request by how hard the request looks; its cap and deadline are the strong tier's.",
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({
      routes: z.array(
        z.strictObject({
          name: z.string(),
          maxOutputTokens: z.number().int(),
          deadlineMs: z.number().int(),
          localOnly: z.boolean(),
          personalData: z.enum(["redact", "send"]),
          tiers: z.strictObject({ fast: z.string(), strong: z.string() }).optional(),
        }),
      ),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  budget_status: {
    title: "Budget status",
    description:
      "Today's budget (a UTC day) for the tenant this key belongs to, in micro-dollars (1,000,000 = 1 US dollar) on the gateway's " +
      "budget basis: the cap, what was spent, what running calls hold, and what is left, for the tenant and for each feature with a " +
      "cap of its own. The tenant comes from the key and can't be chosen. A call that would need more than is left is refused.",
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({
      tenant: z.string(),
      day: z.string(),
      basis: z.enum(["cost", "shadow"]),
      resetsAt: z.string(),
      total: ScopeBalanceSchema,
      features: z.array(ScopeBalanceSchema.extend({ feature: z.string() })),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
} as const satisfies Record<McpToolName, unknown>;

/** Registers one tool on a per-request server, with its locked definition and its handler. */
export function registerTool(server: McpServer, tool: McpToolName, run: () => Promise<ToolResult>): void {
  // One call per tool, so each definition keeps its own schema types.
  if (tool === "list_routes") server.registerTool(tool, TOOL_DEFINITIONS.list_routes, run);
  else server.registerTool(tool, TOOL_DEFINITIONS.budget_status, run);
}

/**
 * The tools this caller sees, in the fixed order: served by the config (by default every tool that can
 * work with it) and, if the key carries a tool list, on it. Calling a tool means first finding it here.
 */
export function visibleTools(config: GatewayConfig, caller: Caller): McpToolName[] {
  const served = config.mcp?.tools ?? MCP_TOOLS.filter((tool) => tool !== "budget_status" || config.money !== undefined);
  const allowed = caller.key?.tools ?? null;
  return MCP_TOOLS.filter((tool) => served.includes(tool) && (allowed === null || allowed.includes(tool)));
}

const ok = (value: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });

/** A refusal the client's model can read: the same code and message the HTTP API would give (ADR 0011, decision 9). */
export function toolError(code: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ error: { code, message, ...extra } }) }], isError: true };
}

export function listRoutes(config: GatewayConfig, caller: Caller): ToolResult {
  const allowed = caller.key?.routes ?? null;
  const routes = routeNames(config)
    .filter((name) => allowed === null || allowed.includes(name))
    .flatMap((name) => {
      const route = resolveRoute(config, name);
      if (route === undefined) return [];
      const tiers = route.difficulty;
      // A tiered route keeps data on this machine only if both its tiers do (startup checks a localOnly one).
      const localOnly = tiers === undefined ? config.routes[name]?.localOnly === true : [tiers.fast.name, tiers.strong.name].every((tier) => config.routes[tier]?.localOnly === true);
      return [
        {
          name,
          maxOutputTokens: route.maxOutputTokens,
          deadlineMs: route.deadlineMs,
          localOnly,
          personalData: route.personalData,
          ...(tiers !== undefined ? { tiers: { fast: tiers.fast.name, strong: tiers.strong.name } } : {}),
        },
      ];
    });
  return ok({ routes });
}

export async function budgetStatus(money: Money | undefined, caller: Caller): Promise<ToolResult> {
  if (money === undefined) return toolError("budgets_off", "budgets are off on this gateway");
  const read = await money.balance(caller.payer.tenant);
  if (read.status === "unknown_tenant") return toolError("unknown_tenant", `tenant "${caller.payer.tenant}" has no budget configured`);
  if (read.status === "unavailable") return toolError("budget_store_unavailable", "the budget store can't be reached; try again shortly");
  const { balance } = read;
  return ok({
    tenant: balance.tenant,
    day: balance.day,
    basis: balance.basis,
    resetsAt: new Date(balance.resetsAt).toISOString(),
    total: balance.total,
    features: balance.features,
  });
}
