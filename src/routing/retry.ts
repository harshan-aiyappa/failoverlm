/**
 * Retry rules. Only the gateway retries (adapters use plain fetch, no SDK
 * retries), so this is the one place a failed call can turn into more calls.
 */

/**
 * Full jitter: a random wait in [0, min(cap, base × 2^attempt)). Without the
 * randomness every client that failed together retries together, and the
 * provider gets hit in waves.
 */
export function fullJitterMs(attempt: number, baseMs: number, capMs: number, random: () => number = Math.random): number {
  return Math.floor(random() * Math.min(capMs, baseMs * 2 ** attempt));
}

/**
 * Retry-After in milliseconds, from delta-seconds ("7") or an HTTP date.
 * Undefined if the header is missing or unreadable.
 */
export function parseRetryAfterMs(value: string | null, now: number = Date.now()): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d{1,9}$/.test(trimmed)) return Number(trimmed) * 1000;
  // An HTTP date starts with the day's name ("Tue, 08 Dec 2026 12:00:30 GMT").
  // Date.parse alone would also take "-5" (the year -5) and mean "retry now".
  if (!/^[A-Za-z]{3}, /.test(trimmed)) return undefined;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - now);
}

/**
 * The wait to obey when a 429 names one in its header, in its body, or in both: the longer. Each says
 * "wait at least this long", so only the longer keeps both. Undefined if neither is usable.
 */
export function longerWaitMs(header: number | undefined, body: number | undefined): number | undefined {
  if (header === undefined || body === undefined) return header ?? body;
  return Math.max(header, body);
}

export interface RetryBudget {
  /** Call once per incoming request: it earns a fraction of a retry. */
  onRequest(): void;
  /** Spends one retry if the budget has one. False means: don't retry, move on. */
  tryRetry(): boolean;
}

/**
 * Caps retries at about `ratio` of requests (default 10%). Each request adds
 * `ratio` of a token, each retry spends a whole one, and the balance never
 * goes above `burst`. During an outage the retries stop once the budget is
 * spent, so failures can't multiply the traffic to a provider that's down.
 */
export function createRetryBudget({ ratio = 0.1, burst = 10 }: { ratio?: number; burst?: number } = {}): RetryBudget {
  // Counted in thousandths of a retry, as integers: ten deposits of 0.1 in
  // floating point add up to 0.9999999999999999, which is not one retry.
  const UNIT = 1000;
  const deposit = Math.round(ratio * UNIT);
  const cap = burst * UNIT;
  let balance = cap;
  return {
    onRequest() {
      balance = Math.min(cap, balance + deposit);
    },
    tryRetry() {
      if (balance < UNIT) return false;
      balance -= UNIT;
      return true;
    },
  };
}
