/**
 * Requests per minute per tenant key: a token bucket in this process. The
 * bucket holds a minute's worth and refills evenly, so a key can burst its
 * whole minute at once and then gets one request per (60 / rate) seconds.
 *
 * Per instance: with N gateways behind a load balancer a key gets up to N
 * times its rate. Budgets (ADR 0004) are the shared cap on money; this is a
 * brake on bursts. A shared limiter would be a Valkey script like the budget's.
 */

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Takes one request from the key's bucket, if there's one left. */
  take(keyId: string, perMinute: number): RateDecision;
}

export function createRateLimiter(now: () => number = Date.now, maxKeys = 10_000): RateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    take(keyId, perMinute) {
      const at = now();
      const perMs = perMinute / 60_000;
      let bucket = buckets.get(keyId);
      if (bucket === undefined) {
        if (buckets.size >= maxKeys) {
          // Full buckets carry no state worth keeping.
          for (const [id, old] of buckets) if (old.tokens + (at - old.at) * perMs >= perMinute) buckets.delete(id);
          if (buckets.size >= maxKeys) buckets.clear();
        }
        bucket = { tokens: perMinute, at };
        buckets.set(keyId, bucket);
      }
      bucket.tokens = Math.min(perMinute, bucket.tokens + (at - bucket.at) * perMs);
      bucket.at = at;
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return { ok: true };
      }
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / perMs / 1000)) };
    },
  };
}
