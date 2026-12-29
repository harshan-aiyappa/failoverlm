# 11 · Tools over MCP

v1.1, part 3. Lessons 1 to 10 are about callers that speak HTTP to `/v1/chat/completions` or
`/v1/prompts/run`. This note is about a second kind of caller: an MCP client, the part of an AI app that
finds tools on servers and calls them on a model's behalf. FailoverLM becomes one of those servers, and its
tools are thin views over what the gateway already does. Written before the code (slice M0). The decisions
behind it (10 to 16) were closed on 29 Dec 2026, all as proposed ([`DECISIONS.md`](../../DECISIONS.md));
the full design is [`docs/design/v1.1-difficulty-and-mcp.md`](../design/v1.1-difficulty-and-mcp.md),
part 2.

## The problem

A support assistant built on MCP wants two things from us:
- a model call that runs under the company's budget and redaction rules;
- a checked ticket triage: `{category, priority, wants_refund, summary}`, schema-valid, paid for by tenant
  `demo`, redacted, and failed over if a provider dies.

Today each such app writes its own HTTP code against the gateway. Nothing tells it which routes its key may
use or how much budget is left, so it finds out by getting a 404 or a 402.

**The target:** the app's MCP client lists our tools, calls `prompt.ticket-triage` with the ticket, and gets
the checked value back. The key, the route, the budget, redaction, output checks, failover and the trace all
apply exactly as they do over HTTP, and the client gets no authority it didn't already have.

## MCP in five facts

For revision 2026-07-28 of the spec:

1. **Messages are JSON-RPC 2.0.** A client sends `tools/list` to see the tools and `tools/call` to run one.
   Every tool has a name, a description, an input JSON Schema, and optionally an output schema.
2. **It is stateless.** There's no handshake and no connection state. Each request carries the protocol
   version and the client's capabilities in its `_meta`, and a server must answer `server/discover`. For a
   gateway that matters: any process can answer any request, like the HTTP API.
3. **Two transports.**
   - **stdio:** the client starts the server as a child process. Most editor and desktop clients work this way.
   - **Streamable HTTP:** the client POSTs to one endpoint; the reply may be plain JSON or a stream. The server
     must check the `Origin` header (DNS rebinding) and treat a closed stream as cancellation.
4. **Authorization is optional.** Over HTTP the spec says a server *should* be an OAuth 2.1 resource server,
   with tokens issued for it alone, and must never pass a client's token on to someone else. Over stdio,
   credentials come from the environment.
5. **Servers must** validate inputs, control access, limit rates and clean up outputs. **Clients must**
   distrust a tool's annotations: "read-only" is the server's claim, not a guarantee.

## What FailoverLM could be in MCP

| Option | For | Against |
|---|---|---|
| A. An MCP server with the gateway's own tools | Small; reuses every control the gateway has | No tool calling inside chat |
| B. Tool calls passed through `/v1/chat/completions` | What tool-using apps need from a gateway | The hardest code: a half-streamed tool call can only be restarted; `tool` messages need redaction in two dialects; not MCP at all |
| C. A proxy in front of other people's MCP servers | The "MCP gateway" products | Inherits their attacks: poisoned tool descriptions, look-alike tools, definitions that change after approval |
| D. The gateway runs the tool loop itself | Server-side assistants | It would execute actions a model chose: the largest attack surface, and the model gains authority |

**Decision 10:** A in v1.1. B comes as v1.2 slices (until then, a request with `tools` still gets a 400).
C is a separate, later project. D is out.

## The four tools

| Tool | Input | Output | Annotations |
|---|---|---|---|
| `list_routes` | none | the routes this key may use: tiers, `localOnly`, `maxOutputTokens` | read-only |
| `budget_status` | none; the tenant comes from the key, never from an argument | cap, spent, held, left, reset time, per feature | read-only |
| `ask` | `route`, `messages`, `max_tokens?`, `feature?` | the text, plus `structuredContent`: model, attempts, failovers, usage, cost, trace id | spends money, not idempotent, open world |
| `prompt.<id>` | the prompt's variables, `route`, `version?` | the checked value; its `outputSchema` is the prompt's own JSON Schema | as `ask` |

- **The list is filtered per key** (the spec allows it), always in the same order. A key can also carry a
  tool list of its own; none means every enabled tool.
- **`cost_report` waits** (decision 13). It needs a ledger read API, which the console is missing too.
- **`ask` isn't streamed** (decision 14). Progress notifications can come later.

## Authority: determinism decides, the model asks

The client's model chooses a tool and writes its arguments. Nothing it writes can widen what the key allows.

- **The tenant is the key's.** `budget_status` takes no tenant argument, and a `tenant` field in any call is
  refused by the strict input schema.
- **The route must be one of the key's routes.** The same 404 rules as HTTP apply, naming only the key's own routes.
- **Unknown fields are refused,** so arguments can't smuggle `targets`, `tenant` or a retired prompt version.
- **One function makes the call.** `authorizeToolCall` (the exercise below) turns key, tool and arguments into
  `{ tool, route, tenant, feature, promptVersion }` or a refusal. It is pure and uses no model.

That's "determinism owns authority" for agent-style callers. The model proposes; config and keys decide.

## Transport and sign-in

- **`POST /mcp`** goes through the same checks as the rest of the API, in the same order: key, rate,
  `Origin`, body size. A bad key gets HTTP 401 and a rate breach 429 before any JSON-RPC is read.
- **The stdio bridge** (`scripts/mcp-stdio.ts`) is a small process an editor can start. It forwards each
  message to the HTTP gateway with a key from its environment, so there's still only one place that enforces
  anything (decision 15).
- **Tenant keys as bearer tokens** (decision 12), not OAuth 2.1. This misses the spec's *should*, and the
  README will say so. OAuth means running an authorization server and binding tokens to this server, and it
  comes with per-user grants, in a later project. A key given to an MCP client is a **spending grant**: whoever
  holds it can spend that tenant's budget on that key's routes, at that key's rate.
- **The official SDK v2** (`@modelcontextprotocol/server`, Apache-2.0) handles the protocol (decision 11).
  ADR 0001's "by hand" was about provider adapters, where the hard part is the stream. Here the hard part is
  authority, not framing.

## Failover, money and checks

- `ask` and `prompt.<id>` call the existing chat handler and prompt runner. Every attempt reserves and
  settles as usual, failover works, and output checks and the repair apply.
- A closed stream aborts the call the way a caller leaving does over HTTP.
- An exhausted budget, a failed check or a route outside the key comes back as a tool result with
  `isError: true`, carrying the HTTP error's code and the reset time. The client's model can read it and
  explain it; it isn't a protocol error.
- **New in the ledger:** a column `via` (`http` or `mcp:<tool>`), so MCP spending can be told apart.
- **Telemetry:**
  - a span `POST /mcp` with the method and the tool;
  - a `traceparent` in `_meta` joins the caller's own trace;
  - requests counted with `kind: mcp`;
  - only `tools/call` counts in the SLI, because `tools/list` is housekeeping.

## Attacks, and what stops each

| Attack | What it looks like here | Defence |
|---|---|---|
| Argument smuggling | `tenant`, `targets` or extra fields in a call | Strict input schemas; the tenant comes from the key |
| Prompt injection through results | `ask` returns model text into another model's context | The tool's description says so; nothing in a result changes a route, hold or tenant |
| Tool poisoning, rug pulls | A tool's description or schema changes after a client approved it | Definitions come only from config and locked prompt files, hashed in `tools.lock.json` and checked in CI; a change needs a reviewed lock update |
| Token passthrough | Forwarding the caller's credential upstream | None: provider keys are the gateway's own; the caller's key never leaves |
| Confused deputy | Tricking a server into using its own powers for someone else | No OAuth proxying here, so the consent-cookie form doesn't apply; the key-as-spending-grant risk remains and is documented |
| DNS rebinding | A web page reaching a loopback server | `Origin` checked; 403 if it isn't allowed |
| Cost loops | A client calling `ask` in a loop | The key's rate limit, then its budget |

## How it's measured (targets *proposed*)

| What | Target | How |
|---|---|---|
| Interop | An SDK v2 client calls every tool: 0 errors | Scripted, against the fake provider |
| Parity | 100 of 100 `ask` calls match the same HTTP chat: attempts, holds, ledger rows | Ledger diff |
| Failover | 0 failed of 300 before the first token, 0 of 300 mid-answer | The existing drivers |
| Budget | 0 calls started after the cap | `measure:money` part 2 |
| Redaction | 0 of 63 planted values reach a provider | The existing set |
| Adversarial | 0 of about 15 MCP cases change tenant, route, hold or prompt version | `test/adversarial` |
| Overhead | ≤ 5 ms p95 over the same non-streamed chat | The overhead harness |
| Tool-list stability | The hash changes only with the lock | CI |

## When not to use it

- App code: call `/v1/chat/completions` directly. It streams, and MCP adds nothing there.
- Per-user permissions inside one tenant: keys are per tenant here. That needs OAuth and grants (later).
- Running other people's tools: that's option C, out of scope.

## Questions I should be able to answer

1. Why is a stateless revision of MCP a good fit for a gateway that runs as several processes?
2. A client calls `budget_status` with `{"tenant": "acme"}`. What happens, and why does the tool take no
   tenant at all?
3. Why does the stdio bridge forward to the HTTP gateway instead of calling the chat handler itself?
4. The spec says an HTTP server *should* use OAuth 2.1. What do we give up by using tenant keys, and what
   does a leaked key let someone do?
5. A prompt file's schema changes in a reviewed pull request. What stops a client from silently getting a
   different tool, and what does the client see?
6. Why is an exhausted budget an `isError: true` result rather than a JSON-RPC error?
7. Option D would let the gateway run tool loops itself. Which rule from Lesson 7 does it break?

## Exercise (mine to write)

`authorizeToolCall(key, toolName, args, config, prompts)`, in `src/mcp/authorize.ts` during slice M3.
It returns `{ tool, route, tenant, feature, promptVersion }` or `{ error, code }`. It is pure, with no
network, clock or model:

- the tool is enabled in config and in the key's tool list (none means all);
- the route is one of the key's routes;
- the tenant is the key's, whatever the arguments say;
- `feature` matches the feature-name rule;
- retired prompt versions and unknown fields are refused.

Tests cover each refusal, plus one case per smuggling attempt above.

## Sources

- MCP 2026-07-28 changelog: https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Streamable HTTP transport: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
- Authorization: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
- Tools: https://modelcontextprotocol.io/specification/2026-07-28/server/tools
- Security best practices: https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices
- TypeScript SDK: https://github.com/modelcontextprotocol/typescript-sdk
- Tool poisoning (Invariant Labs, Apr 2025): https://invariantlabs.ai/blog/mcp-security-notification
- MCPTox: https://arxiv.org/abs/2508.14925
