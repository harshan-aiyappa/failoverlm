# Limitations

What v1.0.0 doesn't do, doesn't promise, or wasn't measured on, and the same for v1.1 (built on a branch, not
released yet; its own section is below). Each line points to the record or decision it comes from. **Production-ready is not claimed for any part.**

## How far the evidence goes

- **No production traffic.** v1 runs locally (`docker compose`) and every number comes from one Apple M4 on
  loopback, with the load generator on the same machine. Evidence level: Project
  ([checklist](../COMPLETION_CHECKLIST.md)).
- **The reliability, money and security numbers are against the fake provider,** which fails on command:
  real providers can't be made to fail 2,700 times in known ways. Real failures (a 401, 503s, a first-token
  timeout) failed over the same way on a handful of requests in the fresh-clone check
  ([record](measurements/2026-12-21-fresh-clone.md)).
- **No paid provider has been called,** OpenAI's own API included. Only OpenRouter's free models, Google's
  Gemini free tier and Ollama were.

## Providers and the API

- **Two dialects:** OpenAI-compatible and Gemini. Claude's own API is a third, and its adapter isn't built
  ([ADR 0008](decisions/0008-provider-dialects.md)).
- **A subset of chat completions.** `messages` (text only; `system`, `user`, `assistant`), `stream`,
  `stream_options.include_usage`, `temperature`, `top_p`, `max_tokens`, `stop` and `seed`. Anything else
  (`tools`, `response_format`, `n`, `max_completion_tokens`, images) gets a 400 that names it. There is no
  `/v1/models` and no `/v1/responses` ([README](../README.md#development)).
- **Free tiers are fit for a demo, not for depending on.** Gemini's free tier took 31 to 52 s to its first
  bytes when it answered on 14 Dec, and later that day answered none of 22 calls
  ([record](measurements/2026-12-14-fresh-clone.md)). On 21 Dec `gemini-flash-latest` answered none of 14,
  while `gemini-flash-lite-latest` answered ([record](measurements/2026-12-21-fresh-clone.md)), so the example
  uses the lite model. OpenRouter's free model was rate-limited every time it
  was tried from 8 to 14 Dec; it answered on 21 Dec.
- **Newer Gemini models ignore `temperature` and `top_p`,** and Google says they will refuse them later. The
  gateway forwards what the caller sent ([ADR 0008](decisions/0008-provider-dialects.md)).

## Failover

- **A continued answer isn't always seamless.** Clean joins on the release code: 52 of 54 by prefill and 45
  of 54 by instruction, on three local models. The others restart a sentence or repeat a phrase
  ([record](measurements/2026-12-21-joins.md)).
- **If the continuation fails too, the caller gets the text so far, then an error.** It happened once in 54
  joins on 21 Dec: the next model returned an empty answer on a route with no third target. The stream ended
  with an error chunk, not a silent cut ([summary](measurements/2026-12-21-release-numbers.md)).
- **Hidden reasoning doesn't carry over.** The continuing model starts its reasoning from scratch, and the
  answer so far is sent again as input and paid for again
  ([ADR 0003](decisions/0003-mid-stream-continuation.md)).
- **On routes that can continue, the first visible word comes one or two token gaps later,** because the
  unfinished word is held back ([ADR 0003](decisions/0003-mid-stream-continuation.md)).
- **No failover once the deadline has passed or the caller has left.** Prompt runs restart on the next
  target instead of continuing ([architecture](architecture.md#request-lifecycle)).

## State and scale

- **Breaker state and key rate limits live in each process.** With N instances, a dead target takes up to
  N × 10 failed calls before every instance stops calling it, and a restarted instance forgets what it
  learned ([ADR 0002](decisions/0002-breaker-state-in-process.md)).
- **Measured on one process:** within target up to 100 requests in flight, about 445 streamed requests a
  second. 200 in flight isn't judged: the harness's own p95 noise, 82 ms, was over the 40 ms target
  ([record](measurements/2026-12-21-release-latency.md)).
- **What breaks first at 10× traffic is reasoned, not measured:** CPU per process, then Valkey round trips,
  then the ledger's write rate ([architecture](architecture.md#scaling-and-limits-budgets-keys-and-telemetry-off)).
- **One region, no response cache.**

## Money

- **Costs come from the gateway's own price table** and aren't reconciled against providers' bills
  ([ADR 0004](decisions/0004-money.md)).
- **Some costs are estimates, and say so:** when a provider sends no usable usage, and for a first-token
  timeout (an input-only row) ([architecture](architecture.md#request-lifecycle)).
- **With Valkey down, each process may still spend a small allowance** ($0.001 an hour by default), then
  answers 503 ([README](../README.md#development)).
- **With Postgres down, the ledger falls behind:** rows go to the log until `npm run money:replay` loads
  them back ([ADR 0004](decisions/0004-money.md)).

## Security

- **Redaction is a safety net, not a guarantee.** It replaces emails, card, Aadhaar and PAN numbers, and
  phone numbers with a `+` country code or an Indian format, including some disguised forms. Names, street
  addresses, bank and passport numbers, most other phone formats, a number split by a blank line or by a
  quoted reply's `>`, a number in a table row, and the `stop` strings all get through. Two plain numbers
  that meet at a wrapped line can be taken for one
  ([record](measurements/2026-12-15-redaction-split-numbers.md), [decisions](../DECISIONS.md)).
- **Redaction's worst case is close to its target:** 32.4 ms against 40 ms on a 200,000-character message,
  on an Apple M4. A slower machine could miss it at that size
  ([summary](measurements/2026-12-21-release-numbers.md)).
- **The injection flags only detect.** They caught 18 of 23 text attacks and change nothing. What stops an
  attack is that no model output can change a route, a budget or a prompt: 0 of 30 cases changed a decision
  ([record](measurements/2026-12-21-release-security.md)).
- **No Postgres row-level security.** There is one database role, and no endpoint returns ledger rows. It
  becomes worth building when tenants can read their own spend ([ADR 0006](decisions/0006-security.md)).
- **Checking an answer against a system of record** (an order ID, a price) stays with the caller
  ([ADR 0005](decisions/0005-prompts-and-checks.md)).

## Quality and evaluation

- **60 synthetic tickets, three local models** (mistral, llama3, deepseek-coder 6.7B) and one reference
  price: direction, not proof. mistral has a head start, since the prompt was written on it against 40 of
  the 60 ([record](measurements/2026-12-21-telemetry.md)).
- **Temperature 0 didn't repeat across days** on the same Ollama and model files
  ([summary](measurements/2026-12-21-release-numbers.md)).
- **Only the labelled set is scored;** scoring live traffic is planned for v1.1
  ([evals](../evals/README.md)).
- **Schema-constrained output isn't used.** Every target gets the schema as an instruction, and the output
  checks do the rest ([ADR 0005](decisions/0005-prompts-and-checks.md)).

## Observability

- **The local stack has no Alertmanager.** The burn-rate alerts are tested with promtool on synthetic
  traffic, not delivered ([ADR 0007](decisions/0007-observability.md)).
- **The gateway being down raises no alert,** and neither do metrics that never reach Prometheus. Nothing
  counted isn't zero bad; that needs an alert on the scrape or on traffic disappearing, in the deployment
  ([SLO](slo.md)).
- **The SLO (99.5% good over 30 days) has never met real traffic.**

## v1.1 (not released yet)

- **The difficulty scorer misses its target.** On the 90 held-out items the heuristic at threshold 0.5 kept 83%
  of all-strong's right answers with half the requests on strong; the target is 95%. It sent none of the 60
  support tickets to strong: tickets are short and have few numbers or step words, so the highest scored 0.486
  ([ADR 0010](decisions/0010-routing-by-difficulty.md), "What D0 measured";
  [record](measurements/2026-12-29-heuristic-curve.md)).
- **The tier numbers come from two local models** (mistral, qwen3:8b with thinking on) on 200 labelled items,
  temperature 0, on one machine ([record](measurements/2026-12-29-routing-tiers.md)). No hosted model was
  measured per tier.
- **A prompt run's repair keeps its first tier;** a repair on the strong tier, the kNN scorer and its embedder
  are v1.2's (ADR 0010, "Scope for v1.1"). No measured run checks that every tiered ledger row carries its tier
  (tests do), and no adversarial text was aimed at the scorer.
- **`/mcp` speaks the 2026-07-28 revision only.** A client on the 2025 handshake is refused with -32022; the
  official TypeScript client does that unless set to negotiate ([record](measurements/2026-12-30-mcp-interop.md)).
  Only that client was tried; MCP Inspector and other languages weren't.
- **No OAuth for MCP.** Tenant keys are the bearer tokens, so a key given to an agent is a spending grant
  ([ADR 0011](decisions/0011-tools-over-mcp.md), decision 3). `ask` isn't streamed.
- **Tool permissions are checked in several places, not in one.** A key's tool list, the tools' strict schemas and the
  chat path's own checks (route, tenant, budget, version) hold the 21 adversarial cases today. `authorizeToolCall`,
  the single function planned to decide every tool call, is a placeholder in v1.1 and moves to a later version
  ([`src/mcp/authorize.ts`](../src/mcp/authorize.ts)).
- **`ask` matched the HTTP chat in 81 of 100 calls, not 100.** Every miss is a reset before the first token
  after a long answer: it's caught by the first-token limit (10 s by default) instead of at once, over HTTP too,
  and the broken attempt gets a row on one door and not the other ([record](measurements/2026-12-30-mcp.md);
  [`FAILURES.md`](../FAILURES.md), open).
- **The MCP numbers are against the fake provider,** with client, gateway and fake in one process: 1.40 ms at
  p95 is a difference between two paths, not a production latency.
- **The console has gaps where the gateway has no endpoint:** the request log, the key list, budget balances,
  breaker state, `/v1/models` and a sign-in ([`docs/console/integration-gaps.md`](console/integration-gaps.md)).
  Those pages say so, and show labelled synthetic rows only with `FAILOVERLM_CONSOLE_FIXTURES=1`. It listens on
  127.0.0.1 only and has no sign-in, so it isn't safe to expose ([ADR 0009](decisions/0009-console.md)).
- **The console's browser tests run against the local test stack:** the real gateway in front of the fake
  provider, not a real model.

## Not in v1 or v1.1

Response caching, multi-region deployment, a hosted dashboard, a learned difficulty scorer (v1.2), tool calls
through the chat API (v1.2), and OAuth for MCP clients.
