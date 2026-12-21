# 03 · Routing, fallback chains and circuit breakers

Everything that happens **before the first token**: which model gets the request, what happens
when it fails, and how the gateway stops wasting time on a provider that's down. Mid-stream
failure is the next note.

## Routing: who gets the request

A route turns a request into an **ordered chain of model targets**. It comes from config, not code,
and it is plain rules. A model may later *suggest* a task type, but which models are allowed, the
budget and the data policy are decided by config ("determinism owns authority").

```yaml
routes:
  extract_json:
    needs: { json_output: true, min_context: 16000 }
    chain: [openrouter/free-a, openrouter/free-b, ollama/mistral]
    deadline_ms: 20000
  private_summary:
    data: local_only            # personal data never leaves the machine
    chain: [ollama/mistral]
    deadline_ms: 30000
```

The router works in three passes:

1. **Hard filters:** capabilities (JSON output, tools, context length), data policy, budget ceiling.
   A target that fails a filter is never tried.
2. **Order:** by the route's preference (cost, quality, speed).
3. **Health:** skip targets whose circuit is open (below).

**A fallback chain never crosses a policy line.** If the only local model is down, a `local_only`
request fails honestly. It doesn't "fall back" to a cloud model. The same holds for a budget
ceiling (no fallback to a pricier model past the cap) and for capabilities (no fallback to a model
that can't produce JSON for an extraction task).

**Fallback changes quality.** The second model answers differently. The response says which model
answered, evaluations are kept per model, and a rising fallback rate is an alert, even when users
see no errors.

## The chain: one request, several attempts

```text
deadline = now + route.deadline
for target in chain:
    if circuit(target) is open:            record "skipped (open)"; continue
    if deadline - now < target.min_useful:  break
    limit  = min(first_token_limit(target, input_tokens), deadline - now)
    result = attempt(target, limit)
    if result is ok:                        stream to caller; done
    if result is transient_5xx and no retry yet and time allows:
        sleep(jittered backoff); retry same target once
    elif result is fatal (400 invalid request, policy):  stop, return the error
    else:                                   next target   # 429, timeout, 404, context too long
nothing left → an honest error listing every attempt
```

Four rules sit inside that loop:

- **One deadline, passed down.** The caller's deadline is shared by every attempt; each attempt gets
  the smaller of its own limit and the time left. Without it, three targets with 8-second limits make
  a caller who gave up at 20 seconds wait 24.
- **Only one layer retries.** If the app's SDK, the gateway and the provider SDK each try 3 times,
  one user request becomes 3 × 3 × 3 = **27 calls** to a provider that's already struggling. The
  official OpenAI and Anthropic SDKs retry twice by default, so the adapters switch that off: the
  gateway owns retries. A **retry budget** (retries ≤ ~10% of requests) caps the rest.
- **Backoff with full jitter:** `sleep = random(0, min(cap, base × 2^attempt))`. Without the
  randomness, every client retries at the same instant and hits the provider in waves.
- **`Retry-After` is honoured or skipped.** If it says 30 s and 8 s are left, move on now.

## Circuit breaker: stop calling what's broken

**Why:** during an outage, every request waits for the first-token limit before failing over. At 5
requests a second, a 10-minute outage with an 8-second limit is 3,000 × 8 s ≈ **6.7 hours** of
users waiting. A breaker notices after the first few failures and skips the target, so failover
becomes instant; a probe every 30 s costs 20 × 8 s instead.

```text
        failure rate ≥ threshold
        (over a minimum volume)
 ┌────────┐ ─────────────────────► ┌────────┐
 │ CLOSED │                        │  OPEN  │  skip this target
 │ normal │ ◄───┐                  └───┬────┘
 └────────┘     │ probe succeeds       │ cool-down ends
                │                      ▼
                │                ┌───────────┐
                └─────────────── │ HALF-OPEN │  let ONE real request through
                                 └─────┬─────┘
                                       │ probe fails → OPEN, longer cool-down
```

Design choices:

| Choice | v1 | Why |
|---|---|---|
| Trip on | Failure **rate** in a rolling window with a minimum volume (e.g. ≥ 50% of ≥ 10 calls in 30 s) | "5 failures in a row" trips on noise at low traffic and reacts slowly at high traffic |
| Counts as failure | 5xx, first-token timeout, mid-stream death, empty output | The target is unhealthy |
| Doesn't count | 400 (our bug), 401/403 (our config: alert and disable), **429** (our quota) | The target isn't broken; we are |
| 429 handling | A separate **cool-down per account or key** until the reset time; for one model only, when the provider says the limit is that model's (added 15 Dec) | OpenRouter's own limit covers all free models, so the cool-down covers all of them. A limit it passes on from one model's provider doesn't, so only that model rests |
| Granularity | Per provider **and** model | One model can be down while others on the same provider work |
| Probe | A real request, one at a time | Synthetic health checks spend quota (50 a day on the free tier) |
| Cool-down | 30 s, doubling on each failed probe, with jitter, capped | Stops flapping and stops every instance probing at once |
| State lives | **In process** (proposal) | See below |

**Where breaker state lives (proposal, to settle in an ADR).** Breakers are *advisory*: if two
gateway instances disagree for a few seconds, the cost is one extra failed call. Budgets are
*authoritative*: if two instances disagree, money is overspent. So breaker state can live in each
process (fast, no dependency), while budgets must live in shared storage (Redis). The draft
architecture puts both in Redis; this note proposes moving breakers in-process.

**When everything looks broken, suspect the detector.** If every breaker opens at once, the
problem is probably on our side (network, DNS, an expired key). Shedding 100% of traffic then
makes it worse. Options: fail fast with an honest error and page someone, or a "panic mode" that
ignores health and tries the chain anyway (Envoy's load balancer does this below 50% healthy hosts).

## Failure modes of this layer

| Failure | What you see | Defence |
|---|---|---|
| Retry storm | Traffic multiplies during an outage | Only the gateway retries; SDK retries off; retry budget |
| Timeout stacking | Callers wait far past their deadline | One deadline, passed down |
| Breaker flapping | A target toggles open and closed | Rate + minimum volume; growing cool-down |
| Fallback crosses policy | Personal data reaches a cloud model | Policy is a filter, never a fallback step |
| Silent quality drop | Answers get worse, no errors | Model in the response; per-model evals; alert on fallback rate |
| Everything open | 100% errors | Suspect ourselves; panic mode or fail fast and page |
| Herd on recovery | All instances probe at once | One probe per target; jittered cool-down |

**What to measure:** attempts per request, fallback rate per route, breaker state changes, time
spent in failed attempts (the "failover tax"), errors by class per target.

## Questions I should be able to answer

1. The caller's deadline is 20 s; the chain has three targets with 8 s first-token limits. Target 1
   times out. How long do targets 2 and 3 get? What happens without a shared deadline?
2. The app's SDK, the gateway and the adapter's SDK each retry twice. How many calls reach a dead
   provider for one user request? What's the fix?
3. A `local_only` route, and Ollama is down. What does the gateway return, and why not OpenRouter?
4. OpenRouter free model X returns 429s and its breaker opens. Right or wrong? What should track
   the 429s instead, and which other targets does it affect?

## Exercise (mine to write)

A circuit breaker as a pure state machine, no network (~50 lines, in `experiments/`):

- `allow(now) → bool`, `record(now, success | failure)`, `state(now)`.
- The clock is passed in, so tests never sleep.
- Tests: it trips only at the threshold *and* the minimum volume; it stays open for the cool-down;
  half-open lets exactly one probe through; a successful probe closes it; a failed probe reopens it
  with double the cool-down.
