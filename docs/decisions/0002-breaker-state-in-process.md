# ADR 0002: Circuit-breaker state lives in each process

- **Status:** Accepted, 2026-12-10 (checkpoint 1): option A, state in each process, for v1. Proposed
  2026-12-08 and built this way in S2. The revisit triggers are under Consequences.
- **Decides:** where the gateway keeps what it knows about its targets' health (circuit breakers and
  rate-limit rests), now and once there is more than one gateway instance.

## Context

The draft architecture put budgets and breaker state together in Redis. They are different kinds
of state:

- **Budgets are authoritative.** If two instances disagree about how much a customer has left,
  money is overspent. They need one shared, atomic store (S4).
- **Breaker state is advisory.** If two instances disagree for a few seconds about whether a target
  is down, the cost is a handful of extra failed calls, each one already handled by the chain (the
  next target answers).

Today there is one instance. The question is what to build now so that more instances don't need a
redesign.

## Options

| | A. In each process | B. Shared in Redis | C. In process, shared through gossip or pub/sub |
|---|---|---|---|
| Speed on every request | Memory read | A network round trip per target tried | Memory read |
| When Redis is down | Unaffected | Breakers stop working, or every call waits on Redis | Unaffected |
| What each instance knows | Only its own calls | Everyone's calls | Everyone's, a moment late |
| Time to trip with N instances | Each needs its own 10 calls, so ~N × 10 failed calls in total | 10 failed calls in total | About 10 |
| Probes after the cool-down | One per instance | One in total | One per instance unless coordinated |
| Moving parts | None | Redis on the hot path | A message channel and its failure modes |

## Proposal

**A: in each process.** One `createHealth()` per gateway process holds a breaker per provider +
model and a rest per provider account (`src/routing/health.ts`).
(Amended 15 Dec 2026: and a rest per provider + model, for a 429 that says the limit is one model's. See
ADR 0008, decision 2.)

Why: the extra cost of A (N × 10 failed calls to trip, N probes) is small and bounded, and every one
of those calls fails over to the next target, so a client sees none of it. B puts a network call
and a second failure mode on the path of every request in order to save a few failed calls. The
breaker's jittered cool-down (±20%) already stops N instances probing at the same instant.

## Consequences

- With N instances, a dead target takes up to N × `minCalls` failed calls before every instance
  stops calling it, and gets up to N probes per cool-down. At v1's scale (one or two instances)
  that is 10 to 20 calls.
- A restart forgets everything: a restarted instance sends traffic to a target that is still down
  until its own breaker trips. Acceptable for advice; budgets are never kept this way.
- Revisit if instances grow past a handful, or if providers start billing for failed calls. The
  move would be C, not B: share the "open" events, keep reads in memory.
