/**
 * What the gateway knows about its targets' health, kept in this process.
 *
 * - A circuit breaker per provider + model: one model can be down while the
 *   others on the same provider work.
 * - A rate-limit cool-down per provider: a 429 is our quota, and on a shared
 *   key (OpenRouter's free tier) one limiter covers every model, so the whole
 *   account rests, not one model.
 *
 * In process, not in Redis: this state only advises. If two gateway instances
 * disagree for a few seconds, the cost is one extra failed call (ADR 0002).
 */
import { createCircuitBreaker } from "./circuit-breaker.ts";
import type { BreakerOptions, CircuitBreaker } from "./circuit-breaker.ts";

export interface TargetName {
  providerName: string;
  model: string;
}

export interface Health {
  /** The target's breaker, created closed on first use. */
  breaker(target: TargetName): CircuitBreaker;
  /** Rest a provider account until `until` (ms on the performance.now() clock). Never shortens a rest. */
  coolDown(providerName: string, until: number): void;
  /** When the provider's rest ends, or undefined if it isn't resting. */
  restingUntil(providerName: string, now: number): number | undefined;
}

export function createHealth(breakerOptions: Partial<BreakerOptions> = {}): Health {
  const breakers = new Map<string, CircuitBreaker>();
  const rests = new Map<string, number>();
  return {
    breaker({ providerName, model }) {
      const key = JSON.stringify([providerName, model]);
      let breaker = breakers.get(key);
      if (breaker === undefined) {
        breaker = createCircuitBreaker(breakerOptions);
        breakers.set(key, breaker);
      }
      return breaker;
    },
    coolDown(providerName, until) {
      rests.set(providerName, Math.max(until, rests.get(providerName) ?? 0));
    },
    restingUntil(providerName, now) {
      const until = rests.get(providerName);
      if (until === undefined) return undefined;
      if (until <= now) {
        rests.delete(providerName);
        return undefined;
      }
      return until;
    },
  };
}
