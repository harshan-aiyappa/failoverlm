/**
 * A circuit breaker for one target (one provider + model): stop sending calls
 * to something that's broken, and let one real call through now and then to
 * see whether it has recovered.
 *
 *   CLOSED ──(failure rate ≥ threshold over ≥ minCalls in the window)──► OPEN
 *   OPEN ──(cool-down ends)──► HALF-OPEN: exactly one call (the probe) is allowed
 *   HALF-OPEN ──(probe succeeds)──► CLOSED, window emptied, cool-down back to the base
 *   HALF-OPEN ──(probe fails)──► OPEN again, cool-down doubled (capped)
 *
 * A pure state machine: no timers, no network. The clock is passed in as
 * `now` (milliseconds), so tests never sleep.
 *
 * Only health failures are recorded as "failure": 5xx, first-token timeout,
 * mid-stream death, empty output. A 400, 401/403 or 429 says nothing about
 * the target's health and must not be recorded here at all (the chain
 * decides that, not the breaker).
 *
 * Exercise 2 (S2): implement createCircuitBreaker so `npm test` passes
 * test/circuit-breaker.test.ts. That file is the spec.
 */

export type BreakerState = "closed" | "open" | "half_open";
export type CallOutcome = "success" | "failure";

export interface BreakerOptions {
  /** How far back the failure rate looks. Calls older than this are forgotten. Default 30 s. */
  windowMs: number;
  /** No trip until the window holds at least this many calls. Default 10. */
  minCalls: number;
  /** Trip when failures / calls in the window is at least this. Default 0.5. */
  failureRate: number;
  /** The first open period. Default 30 s. */
  coolDownMs: number;
  /** Each failed probe doubles the cool-down, up to this. Default 5 min. */
  maxCoolDownMs: number;
  /**
   * Returns a number in [0, 1). An open period lasts cool-down × (0.8 + 0.4 × random()),
   * so ±20%, which stops every gateway instance probing at the same moment.
   * Default Math.random; tests pass a fixed value.
   */
  random: () => number;
}

export const DEFAULT_BREAKER_OPTIONS: BreakerOptions = {
  windowMs: 30_000,
  minCalls: 10,
  failureRate: 0.5,
  coolDownMs: 30_000,
  maxCoolDownMs: 300_000,
  random: Math.random,
};

export interface CircuitBreaker {
  /**
   * May a call go to this target now? CLOSED: always. OPEN: never. HALF-OPEN:
   * true once (that call is the probe), then false until the probe's outcome
   * is recorded.
   */
  allow(now: number): boolean;
  /**
   * The outcome of a call that allow() let through. Every allowed call must be
   * recorded, or a half-open breaker waits for its probe forever. Outcomes that
   * arrive while OPEN are ignored (calls that started before it opened).
   */
  record(now: number, outcome: CallOutcome): void;
  /** The state at `now`, for logs and metrics. Only looks: never uses up the probe. */
  state(now: number): BreakerState;
  /**
   * While OPEN: when the probe will be let through, so an error can say when to
   * retry (checkpoint 1). Otherwise undefined. Only looks, like state().
   */
  reopensAt(now: number): number | undefined;
}

export function createCircuitBreaker(options: Partial<BreakerOptions> = {}): CircuitBreaker {
  const o = { ...DEFAULT_BREAKER_OPTIONS, ...options };
  let calls: { at: number; failed: boolean }[] = [];
  let isOpen = false;
  let openUntil = 0;
  let coolDown = o.coolDownMs;
  let probeOut = false;

  function open(now: number): void {
    isOpen = true;
    openUntil = now + coolDown * (0.8 + 0.4 * o.random());
    probeOut = false;
  }

  function state(now: number): BreakerState {
    if (!isOpen) return "closed";
    return now < openUntil ? "open" : "half_open";
  }

  return {
    state,
    reopensAt: (now) => (state(now) === "open" ? openUntil : undefined),
    allow(now) {
      const current = state(now);
      if (current === "closed") return true;
      if (current === "open" || probeOut) return false;
      probeOut = true;
      return true;
    },
    record(now, outcome) {
      const current = state(now);
      if (current === "open") return;
      if (current === "half_open") {
        if (outcome === "success") {
          isOpen = false;
          calls = [];
          coolDown = o.coolDownMs;
          probeOut = false;
        } else {
          coolDown = Math.min(coolDown * 2, o.maxCoolDownMs);
          open(now);
        }
        return;
      }
      calls.push({ at: now, failed: outcome === "failure" });
      calls = calls.filter((call) => now - call.at < o.windowMs);
      const failures = calls.filter((call) => call.failed).length;
      if (calls.length >= o.minCalls && failures / calls.length >= o.failureRate) open(now);
    },
  };
}
