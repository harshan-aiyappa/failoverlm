# ADR 0011: Tools over MCP, as thin views over the gateway

- **Status:** Approved, 2026-12-29 (Harshan): decisions 1 to 9 as written; decision 10 changed on approval
  (below). The decisions were made the same day (numbers 10 to 16 in [`DECISIONS.md`](../../DECISIONS.md)).
  Becomes Accepted when it is built, tested and measured (slices M1 to M4). M1 and M2 were built on 29 Dec 2026.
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
| 10 | ~~Built after routing by difficulty.~~ **Changed on approval (Harshan, 29 Dec): M1 starts now, alongside the difficulty slices.** *(DECISIONS 16)* | D1 already built the tiered route, so `list_routes` shows tiers from the start; the long per-tier measurement leaves time for MCP work that needs no model. | Two parts in progress at once. |

## Consequences

- The ledger gains a column `via` (`http` or `mcp:<tool>`); spans gain the method and tool; a `traceparent`
  in `_meta` ~~joins the caller's trace~~ is recorded as a link to the caller's trace, not as the parent (Harshan,
  29 Dec 2026; see "What M2 built"); only
  `tools/call` counts in the SLI.
- Startup refuses MCP beyond loopback without keys, and a prompt schema that isn't JSON Schema 2020-12
  (it becomes the tool's `outputSchema`).
- `budget_status` needs one balance read from the money layer; the console's proposed budget-balance
  endpoint can share it.
- About 15 new adversarial cases join `test/adversarial`, and the existing failover, money and redaction
  drivers run through `ask` as well as HTTP (targets in the lesson).

## What M1 built (29 Dec 2026)

`POST /mcp` with `server/discover`, `tools/list` and two tools, `list_routes` and `budget_status`, with the
choices the decisions above left open:

- **Config.** MCP is off unless the config has an `"mcp"` block: `{ "enabled": true, "tools": [...],
  "allowedOrigins": [...], "callsPerMinute": 60 }`. Without `tools`, every built tool that applies is offered
  (`budget_status` only with budgets on). Startup refuses a tool listed twice, `budget_status` without money,
  an allowed origin that isn't a bare origin, and MCP beyond loopback without keys.
- **Order of checks.** Key (401) and the key's own rate, then the MCP rate per key, or per address without
  keys (429 `rate_limited`), then `Origin`: a browser origin not in `allowedOrigins` is 403
  `origin_not_allowed` (against DNS rebinding); no `Origin`, as from a server, passes. Then body size (413),
  then `x-failoverlm-tenant`, which must match the key's tenant (403 `tenant_mismatch`). Only then does the SDK
  read the JSON-RPC.
- **The protocol** is the SDK's (`createMcpHandler`, JSON responses, no sessions). 2025-era clients are
  refused with -32022 naming `2026-07-28`; headers that disagree with the body, -32020; a request without
  the `_meta` envelope, -32602; an unknown method, 404 -32601; a batch, -32600. Every tool has a strict empty
  input schema, an output schema, and read-only, idempotent annotations.
- **Tool scope.** A key may carry a tool list (`npm run keys -- create … --tools list_routes`, the new
  column `tenant_keys.tools`; none means every tool the server offers). Each request lists and registers
  only the tools in both the config and the key's list, so a hidden tool is "not found" (-32602) at call
  time as well as missing from `tools/list`. The exercise `authorizeToolCall` takes over the call path in M3.
- **`list_routes`** returns the key's routes with cap, deadline, `localOnly` and `personalData`; a tiered
  route names its two tiers (its cap and deadline are the strong tier's) and is `localOnly` only if both are.
  **`budget_status`** reads the tenant's day: cap, spent, held and left for the total and each feature, and
  when it resets. The tenant comes from the key; a tenant in the arguments is refused by the strict schema. A
  budget store that is down is `isError` with `budget_store_unavailable`, counted bad.
- **The lock.** `npm run tools:lock` writes `tools.lock.json`, one SHA-256 per tool over its canonical
  `tools/list` entry; `--check` fails on any change, and CI runs it (so does `test/mcp.test.ts`). The gateway
  refuses to start with MCP on if the lock doesn't match, naming each tool that changed.
- **Records.** Root spans get `mcp.protocol.version`, `mcp.method.name` and `gen_ai.tool.name`; a
  `tools/call` gets an outcome like any request, and every other MCP method is `mcp_housekeeping`, excluded
  from the SLI. SDK warnings are logged as `mcp_sdk` (one at startup says JSON responses drop mid-call
  notifications; no M1 tool sends any) and refusals as `mcp_refused`.
- **Not yet:** `ask`, `prompt.<id>`, the ledger's `via` column, a `traceparent` from `_meta`, the stdio
  bridge (M2, M3); interop with real clients and the overhead number (M4).

## What M2 built (29 Dec 2026)

The tool `ask` (`src/mcp/ask.ts`): `route`, `messages`, `max_tokens?` and `feature?` in; the answer's text, the
route (the tier's, on a tiered route) and tier, the model, the finish reason, attempts, failovers, usage, the
cost with budgets on, the request id and, with tracing on, the trace id out.

- **It is the HTTP API's non-streamed chat, called in process.** The same route checks in the same order (an
  unknown route names only the key's routes), the HTTP API's own request parser, then the chat handler writing
  to a captured response, as the prompt runner does. Failover, holds, redaction, the ledger and the spans are
  therefore the HTTP API's own. `test/mcp-ask.test.ts` runs the same request both ways on two identical
  gateways and compares the ledger rows field by field: a plain answer, a failover before the first token (three
  attempts), an answer continued after it broke (one failover, two rows) and an exhausted budget (no call, no
  row, the same message and Retry-After).
- **The tenant is the key's;** `feature` may be chosen and wins over the feature header, and its own budget
  applies. The strict schema refuses anything else (`tenant`, `targets`, a `tool` message). Choosing the tier
  isn't offered over MCP in v1.1.
- **Refusals are results** (decision 9): `isError: true` with the code, the message and the HTTP status the same
  request would have got, and `retryAfterSeconds` where the HTTP API sends Retry-After.
- **Records.** Each ledger row gets `via` (`http`, or `mcp:ask`; a check constraint allows nothing else). The cost
  in the result is what the ledger charged: `Hold.settle` now returns what it counted, and the chat handler adds
  it up for a caller that asks (`ChatContext.tally`). The request's SLI outcome is the one the chat handler
  recorded, so an `ask` counts exactly as the same HTTP request would, and the request log names its route.
- **Cancellation.** A client that closes the connection aborts the chat handler, as a departed HTTP caller does:
  the call stops, its hold is freed, no row is written, and nothing is written back, so it counts as `abandoned`.
  (A first version still wrote the SDK's reply to the closed socket, which made it count `client_closed`; the
  test caught it.) Stateless 2026-07-28 has no session for a `notifications/cancelled` to reach, so closing the
  connection is the only cancellation.
- **Traces.** The chat handler's attempt spans are children of `POST /mcp`. A `traceparent` in `_meta` (SEP-414)
  is recorded as a **link** on that span, not as its parent, so the caller's trace and ours point at each other
  but each request still starts its own trace. **Decided (Harshan, 29 Dec 2026): the link stays.** It departs from
  the Consequences line as first written, because ADR 0007 decision 9 refuses incoming traceparents (a caller could
  force our sampling, or put our spans into a trace id of its choosing). Making it the parent would have been a
  two-line change plus a sampler that ignores the caller's flag.

## What M1 to M4 measured

Nothing yet. M1 and M2 have tests only (`test/mcp.test.ts`, 22; `test/mcp-ask.test.ts`, 15); the numbers
(parity over 100 calls, failover, budget, overhead) come in M4.
