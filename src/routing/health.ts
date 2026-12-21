/**
 * What the gateway knows about its targets' health, kept in this process.
 *
 * - A circuit breaker per provider + model: one model can be down while the
 *   others on the same provider work.
 * - A rate-limit cool-down per provider account: a 429 is our quota, and a limit
 *   on the key covers every model behind it, so the whole account rests. When the
 *   provider says the limit is one model's (OpenRouter passing on an upstream
 *   provider's 429), only that model rests and the others stay in the walk.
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
  /**
   * Rest a provider account until `until` (ms on the performance.now() clock), or only one of its
   * models when `model` is given. Never shortens a rest.
   */
  coolDown(providerName: string, until: number, model?: string): void;
  /**
   * When the account's rest ends, or undefined if it isn't resting. With `model`: when that model can
   * be called again, the later of the account's rest and its own.
   */
  restingUntil(providerName: string, now: number, model?: string): number | undefined;
}

export function createHealth(breakerOptions: Partial<BreakerOptions> = {}): Health {
  const breakers = new Map<string, CircuitBreaker>();
  /** Keyed by [provider] for an account's rest and [provider, model] for one model's. */
  const rests = new Map<string, number>();
  const restOf = (key: string, now: number): number | undefined => {
    const until = rests.get(key);
    if (until === undefined) return undefined;
    if (until <= now) {
      rests.delete(key);
      return undefined;
    }
    return until;
  };
  return {
    breaker({ providerName, model }) {
      const key = keyOf(providerName, model);
      let breaker = breakers.get(key);
      if (breaker === undefined) {
        breaker = createCircuitBreaker(breakerOptions);
        breakers.set(key, breaker);
      }
      return breaker;
    },
    coolDown(providerName, until, model) {
      const key = keyOf(providerName, model);
      rests.set(key, Math.max(until, rests.get(key) ?? 0));
    },
    restingUntil(providerName, now, model) {
      const account = restOf(keyOf(providerName), now);
      const own = model === undefined ? undefined : restOf(keyOf(providerName, model), now);
      return account === undefined || own === undefined ? (account ?? own) : Math.max(account, own);
    },
  };
}

function keyOf(providerName: string, model?: string): string {
  return JSON.stringify(model === undefined ? [providerName] : [providerName, model]);
}
