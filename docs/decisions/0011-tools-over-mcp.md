# ADR 0011: Tools over MCP, as thin views over the gateway

- **Status:** Proposed, 2026-12-29 (slice M0). The decisions below were made on 29 Dec 2026 (Harshan, all as
  proposed; numbers 10 to 16 in [`DECISIONS.md`](../../DECISIONS.md)). Becomes Accepted when it is built,
  tested and measured (slices M1 to M4) and Harshan approves it.
- **Decides:** how FailoverLM serves MCP clients: which tools, over which transports, signed in how, and why
  none of it gives a client more authority than its key already has. The teaching note is
  [`docs/learn/11-tools-over-mcp.md`](../learn/11-tools-over-mcp.md); the full design is
  [`docs/design/v1.1-difficulty-and-mcp.md`](../design/v1.1-difficulty-and-mcp.md), part 2.

## Context

MCP clients reach tools by listing them on servers and calling them for a model. An app that wants a model
call under a company's budget and redaction, or a checked ticket triage, has to write its own HTTP code
against FailoverLM today, and can't see which routes its key may use or what budget is left.

The spec's revision of 2026-07-28 is stateless (no handshake; version and capabilities in each request's
`_meta`; a required `server/discover`), has two transports (stdio and Streamable HTTP), makes authorization
optional (an OAuth 2.1 resource server is a *should* over HTTP), and puts input validation, access control,
rate limits and output cleaning on the server. The known attacks on MCP (tool poisoning, definitions that
change after approval, token passthrough, confused deputies, DNS rebinding) all come from trusting what a
server or a model says about itself.

## Decisions

| # | Decision | Why | Given up |
|---|---|---|---|
| 1 | **FailoverLM is an MCP server for its own tools only** (`POST /mcp`). Passing tool calls through `/v1/chat/completions` waits for v1.2; proxying other servers' tools is a separate project; the gateway never runs a tool loop. *(DECISIONS 10)* | Small, and every existing control applies: keys, routes, budgets, redaction, checks, traces. The other options either execute model-chosen actions or inherit other servers' attacks. | Tool-using chat through the gateway, until v1.2. |
| 2 | **The official TypeScript SDK v2** (`@modelcontextprotocol/server`, Apache-2.0) handles the protocol. *(DECISIONS 11)* | It implements the 2026-07-28 revision; the hard part here is authority, not framing. ADR 0001's "by hand" was about provider streams. | One dependency more, and its release pace. |
| 3 | **Tenant keys as bearer tokens,** checked exactly as on the HTTP API, before any JSON-RPC is read. No OAuth 2.1 in v1.1. *(DECISIONS 12)* | No authorization server to run; one key model for every caller. | The spec's *should*; per-user grants. The README says so, and a key given to an MCP client is documented as a spending grant. |
| 4 | **Four tools:** `list_routes`, `budget_status`, `ask`, `prompt.<id>`. The list is filtered per key and in a fixed order; keys may carry a tool list. `cost_report` waits for a ledger read API. *(DECISIONS 13)* | Each is a view over something the gateway already does, so no new behaviour needs its own tests of money or failover. | Cost reports over MCP. |
| 5 | **`ask` and `prompt.<id>` aren't streamed.** *(DECISIONS 14)* | The result is one value with its metadata; a closed stream still cancels. | Progress notifications, until later. |
| 6 | **Streamable HTTP, plus a stdio bridge** that forwards to the HTTP gateway with a key from its environment. *(DECISIONS 15)* | Editor and desktop clients mostly start stdio servers; forwarding keeps one place that enforces anything. | A hop for stdio clients. |
| 7 | **Authority in one pure function,** `authorizeToolCall` (exercise): tool enabled and in the key's scope, route in the key's routes, tenant from the key whatever the arguments say, feature name valid, retired versions and unknown fields refused. | "Determinism owns authority" for MCP clients, testable without a network. | — |
| 8 | **Tool definitions are locked:** they come only from config and locked prompt files, and each `tools/list` is hashed into `tools.lock.json`, checked in CI. | A changed description or schema can't reach clients without a reviewed lock change: our defence against being the server that rug-pulls. | A lock update with every tool change. |
| 9 | **Errors a model can act on are results, not protocol errors:** an exhausted budget, a failed check or a route outside the key returns `isError: true` with the HTTP error's code and reset time. A bad key is HTTP 401 and a rate breach 429, before JSON-RPC. | The client's model can read and explain a result; transport failures stay transport failures. | — |
| 10 | **Built after routing by difficulty.** *(DECISIONS 16)* | `list_routes` can then show tiers, and the plan's routing gap closes first. | MCP arrives about four weeks later. |

## Consequences

- The ledger gains a column `via` (`http` or `mcp:<tool>`); spans gain the method and tool; a `traceparent`
  in `_meta` joins the caller's trace; only `tools/call` counts in the SLI.
- Startup refuses MCP beyond loopback without keys, and a prompt schema that isn't JSON Schema 2020-12
  (it becomes the tool's `outputSchema`).
- `budget_status` needs one balance read from the money layer; the console's proposed budget-balance
  endpoint can share it.
- About 15 new adversarial cases join `test/adversarial`, and the existing failover, money and redaction
  drivers run through `ask` as well as HTTP (targets in the lesson).

## What M1 to M4 measured

Nothing yet. This section is filled in as the slices land.
