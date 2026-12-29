/**
 * Exercise M3 (v1.1, ADR 0011 decision 7): authority over MCP tool calls, in
 * one pure function. "Determinism owns authority": what a caller may do is
 * decided here, from the key and the config, never from what the arguments,
 * the client or a model say.
 *
 * Every tools/call goes through authorizeToolCall before its tool runs
 * (src/mcp/endpoint.ts), with the arguments the SDK has already checked
 * against the tool's strict schema. Check them again anyway: this function is
 * the one place that decides, so it must hold even if a schema is loosened,
 * and its spec calls it directly with hostile arguments.
 *
 * The spec is test/mcp-authorize.test.ts: its cases are marked `todo` until
 * they pass; then set `EXERCISE` to {} there.
 *
 * Grant { ok: true, tool, route?, tenant, feature, promptVersion? }, or refuse
 * with { ok: false, code, error, status }: the code, status and message the
 * same HTTP request would get (decision 9). For the route and version refusals
 * the message must be the HTTP API's word for word, because clients compare
 * them: `unknownRouteMessage` and `routeNotAllowedMessage` in tools.ts, and
 * the message `selectPrompt` (src/prompts/registry.ts) gives for a version.
 * For the others, say plainly what was wrong.
 * 1. The tool is served by the config and on the key's tool list, if the key
 *    has one (`servedTools` in tools.ts, with `promptTools(prompts)` for the
 *    `prompt.<id>` ones). Otherwise `tool_not_found`, 404: for this caller a
 *    hidden tool doesn't exist. Names are exact (no case folding).
 * 2. No argument the tool doesn't define (`argumentNames` in tools.ts):
 *    `invalid_arguments`, 400. A `tenant`, `targets` or `model` stops here.
 * 3. `ask` and `prompt.<id>` name a route that exists (`resolveRoute`;
 *    otherwise `model_not_found`, 404, or `invalid_arguments` if missing) and
 *    is in the key's routes (`route_not_allowed`, 403).
 * 4. The tenant is the key's, or with keys off the server's payer: never an
 *    argument.
 * 5. `feature`, if given, is one name (`PAYER_NAME`; otherwise `invalid_payer`,
 *    400); if not given, the caller's.
 * 6. `prompt.<id>` with a `version`: a released version of that prompt
 *    (`prompt_not_found`, 404) not in `config.retiredPrompts`
 *    (`prompt_retired`, 410). Without one, `promptVersion` stays unset and the
 *    tool serves the pin (or its canary).
 * Pure: no I/O, no clock, no randomness, and the arguments are never changed.
 *
 * PLACEHOLDER until the exercise is done: it grants every call the SDK let
 * through, with the route, feature and version taken from the arguments as
 * they are. The tools still check the route, the tenant's budget and the
 * version themselves, as M2 did, so nothing is weaker than before; what is
 * missing is the one function that decides and can be tested without a
 * network.
 */
import type { GatewayConfig } from "../config.ts";
import type { PromptRegistry } from "../prompts/registry.ts";
import type { Caller } from "./tools.ts";

/** A call let through, with what the tool must use: never the arguments' own idea of these. */
export interface ToolGrant {
  ok: true;
  tool: string;
  /** For ask and prompt.<id>: the route to use. */
  route?: string;
  tenant: string;
  feature: string;
  /** For prompt.<id>: the version the caller named, if any. */
  promptVersion?: number;
}

/** A call refused, as the same HTTP request would be. */
export interface ToolRefusal {
  ok: false;
  code: string;
  error: string;
  status: number;
}

export type ToolDecision = ToolGrant | ToolRefusal;

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the placeholder ignores config and prompts; the exercise needs both
export function authorizeToolCall(caller: Caller, tool: string, args: Readonly<Record<string, unknown>>, config: GatewayConfig, prompts: PromptRegistry | undefined): ToolDecision {
  // PLACEHOLDER (see above).
  return {
    ok: true,
    tool,
    ...(typeof args.route === "string" ? { route: args.route } : {}),
    tenant: caller.payer.tenant,
    feature: typeof args.feature === "string" ? args.feature : caller.payer.feature,
    ...(typeof args.version === "number" ? { promptVersion: args.version } : {}),
  };
}
