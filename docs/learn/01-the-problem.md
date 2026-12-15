# 01 · The problem a gateway solves

Design notes, written before any code. Each note in `docs/learn/` covers one topic and ends with
questions I should be able to answer once I've understood it.

## What a gateway is

A layer between apps and model providers that every model call goes through. It decides which
model answers, what happens when one fails, what the call costs, and who may spend what. It does
for model calls what an API gateway does for web services: the rules live in one place instead
of being re-invented in every app.

```text
 Apps (chat UI, agents, internal tools)
              │  one API
              ▼
        ┌─────────────┐   budgets, circuit state ──► Redis
        │ FailoverLM  │   cost record, request log ─► Postgres
        │  (gateway)  │   traces ───────────────────► OpenTelemetry
        └──────┬──────┘
   ┌───────────┼────────────┬─────────────┐
   ▼           ▼            ▼             ▼
 OpenRouter  Gemini   Claude / OpenAI  Ollama (local)
```

## Five problems

| Problem | What it looks like | Where I've hit it |
|---|---|---|
| **Providers fail partially** | 429 rate limits, overloaded and 5xx errors, a slow first token, a stream that goes silent, **HTTP 200 with an empty answer** | My site's Ask AI returned 200 with empty answers on every request until telemetry caught it; some streams stayed open ~30 s after the text had finished |
| **The bill surprises you** | A prompt change doubles input tokens; reasoning models spend hidden tokens you still pay for | A setting meant to *hide* reasoning switched it *on* and spent the whole token budget before any answer |
| **Models get retired** | A model you depend on disappears at short notice; a new version answers differently | Retired models had to be replaced in the site's model chain |
| **Every provider has its own dialect** | Request shape, stream format, tool calls, finish reasons, error codes all differ | The site uses one aggregator, so this was hidden; a gateway is where it gets solved |
| **Nobody enforces the rules** | Keys in every app, no per-customer budget, no audit trail, personal data sent unchecked | One site has a shared daily budget; a gateway does it for every app and customer |

**The lesson in the first row:** failure isn't an error code. A gateway has to check the content
as well: empty, cut off (`finish_reason: length`), invalid against the expected schema, or stalled.

## Why it grows

- **Agents multiply calls.** One task can make 10–30 model calls, so per-call failure compounds.
- **More models, faster churn:** retirements, price changes, more routing choices.
- **AI spend is a tracked cost line:** cost per customer and per feature becomes a requirement.
- **Security and audit reviews** want one controlled path to every model.
- **Hybrid deployments:** cloud models for most work, local models for private data.

## What already exists

| Tool | What it is |
|---|---|
| LiteLLM | Open-source Python proxy and SDK: one API over many providers, with retries, fallbacks, budgets |
| Portkey | Gateway product (hosted and open-source): routing, fallbacks, caching, observability |
| OpenRouter | Hosted aggregator: many models behind one key, with model fallback lists |
| Platform gateways | Vercel AI Gateway, Cloudflare AI Gateway, Kong, AWS Bedrock |

In production I'd start on one of these. What FailoverLM adds, and proves with numbers, is the
part that's hardest to see in their docs: failing over **in the middle of a stream** without
charging twice, plus budgets that stop spend before it happens and a cost record a buyer can read.
(Corrected 15 Dec 2026: this note said `docs/decisions/` would check each tool against its own
documentation. That comparison wasn't written, so the table above is a starting point, not a checked
claim about any of them.)

## From one site to a gateway

| Ask AI on my site today | FailoverLM |
|---|---|
| A fixed model chain | Config-driven routing by task type, cost and speed |
| Fallback to rule-based answers | A chain across providers, then an honest degraded answer |
| One 8-second stall cut-off | Separate first-token, between-token and total timeouts, plus a circuit breaker |
| One shared daily budget | Budgets per customer and per feature, checked before spending |
| Traces with cost in analytics | A queryable cost record by day, customer and feature |
| Output guards and a public eval page | Schema checks with one repair attempt; sampled requests sent for evaluation |

## Questions I should be able to answer

1. List every way a model call can **look successful but fail**. How does a gateway detect each one?
2. An agent makes 12 calls per task and each call fails 1% of the time, with no retries. Roughly
   what share of tasks fail? Why does retrying the same provider often not help during an outage?
3. A company already pays for an aggregator. Give two reasons its platform team might still put its
   own thin gateway in front.
