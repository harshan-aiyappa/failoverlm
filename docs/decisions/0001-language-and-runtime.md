# ADR 0001: Language and runtime

- **Status:** Accepted, 2026-12-08 (proposed 2026-12-07).
- **Decides:** what FailoverLM is written in, and whether it's a library, a service, or both.

## Context

FailoverLM sits on the hot path of every model call, so it has to:

1. **Control streams byte by byte.** Mid-stream failover means reading a provider's stream,
   noticing it has stalled or broken, and continuing on another provider without the caller's
   stream closing. A wrapper that hides the stream behind a single callback makes this hard.
2. **Add little latency.** Model calls take hundreds of milliseconds to seconds; the gateway's own
   work should stay in the low tens of milliseconds.
3. **Be usable two ways:** embedded in an app as a library, and run standalone as a service that
   any language can call over HTTP.
4. **Have a first real user.** My portfolio site (Next.js) runs Ask AI on a hand-built model chain
   today and is the first app that will move onto FailoverLM.

## Options

| | A. TypeScript (Node) | B. Python (FastAPI on LiteLLM) | C. Go |
|---|---|---|---|
| Stream control | Full: web streams / async iterators over raw SSE | Good: iterate LiteLLM's normalised chunks; mid-stream resume is ours to build either way | Full, very efficient |
| Use as a library in the first real app (Next.js) | Direct import | Needs the HTTP service | Needs the HTTP service |
| Provider coverage on day one | Write adapters (or use a TS SDK for the request side) | Very wide through LiteLLM | Write adapters |
| Gateway overhead | Low; fine for I/O-bound work | Low; fine for I/O-bound work | Lowest |
| My depth today | Strong (production, every platform) | Strong (production FastAPI) | Weak |
| What it shows a reviewer | The hard part built, not wrapped | Strong integration; the hard part partly inside a dependency | New-language learning |

## Proposal

**A: TypeScript, as a library plus a thin HTTP service.** Mid-stream failover is the reason this
project exists, and it needs direct control of the stream; TypeScript gives that and lets the first
real user import it without a network hop. Adapters for two providers (OpenRouter and Ollama) are
small, and the adapter interface keeps more providers cheap to add.

**What we give up:** LiteLLM's wide provider coverage on day one. If FailoverLM later needs many
providers quickly, a LiteLLM proxy can sit *behind* it as one more provider.

## Decision

**A: TypeScript, a library plus a thin HTTP service.** Decided 2026-12-08 at gate G1
(`docs/learn/09-build-plan.md`).

How it runs:

- **Node 24.** It runs TypeScript files directly by stripping types, so tests and scripts need no
  build step. The code uses only syntax that can be stripped (`erasableSyntaxOnly`): no enums, no
  namespaces, no constructor parameter properties.
- **TypeScript 6.0 for type checking,** not 7.0. TypeScript 7 (the new native compiler) was
  released, but typescript-eslint supports TypeScript up to 6.0 only. Revisit when it supports 7.
- **A build step for publishing** (compiled JavaScript plus type declarations) comes when the
  library is published, not before.
- **Consequences:** two provider adapters are written by hand (OpenRouter and Ollama, then one more
  free hosted API). Name detection for redaction (Presidio is Python) waits for a sidecar; v1
  redacts with patterns.
