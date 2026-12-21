/**
 * The chain's rules, without HTTP: retry backoff and budget, error classes,
 * and where health state is kept.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classify, DEFAULT_RATE_LIMIT_COOL_DOWN_MS } from "../src/routing/failures.ts";
import type { AttemptFailure } from "../src/routing/failures.ts";
import { createHealth } from "../src/routing/health.ts";
import { createRetryBudget, fullJitterMs, longerWaitMs, parseRetryAfterMs } from "../src/routing/retry.ts";

describe("retry rules", () => {
  it("full jitter: anywhere from 0 up to min(cap, base × 2^attempt)", () => {
    assert.equal(fullJitterMs(0, 250, 2_000, () => 0), 0);
    assert.equal(fullJitterMs(0, 250, 2_000, () => 0.999), 249);
    assert.equal(fullJitterMs(2, 250, 2_000, () => 0.5), 500);
    assert.equal(fullJitterMs(10, 250, 2_000, () => 0.5), 1_000, "capped");
  });

  it("reads Retry-After as seconds or as an HTTP date", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    assert.equal(parseRetryAfterMs("7", now), 7_000);
    assert.equal(parseRetryAfterMs(" 0 ", now), 0);
    assert.equal(parseRetryAfterMs("Tue, 08 Dec 2026 12:00:30 GMT", now), 30_000);
    assert.equal(parseRetryAfterMs("Tue, 08 Dec 2026 11:00:00 GMT", now), 0, "a date in the past means now");
    assert.equal(parseRetryAfterMs(null, now), undefined);
    assert.equal(parseRetryAfterMs("soon", now), undefined);
    assert.equal(parseRetryAfterMs("-5", now), undefined);
  });

  it("a wait in the header and in the body: the longer, so both are kept; one alone is taken as it is", () => {
    assert.equal(longerWaitMs(7_000, 42_000), 42_000);
    assert.equal(longerWaitMs(42_000, 7_000), 42_000);
    assert.equal(longerWaitMs(0, 7_000), 7_000);
    assert.equal(longerWaitMs(7_000, undefined), 7_000);
    assert.equal(longerWaitMs(undefined, 0), 0);
    assert.equal(longerWaitMs(undefined, undefined), undefined);
  });

  it("the budget allows a burst, then about one retry per ten requests", () => {
    const budget = createRetryBudget({ ratio: 0.1, burst: 3 });
    assert.deepEqual([budget.tryRetry(), budget.tryRetry(), budget.tryRetry(), budget.tryRetry()], [true, true, true, false]);
    for (let i = 0; i < 9; i++) budget.onRequest();
    assert.equal(budget.tryRetry(), false, "0.9 of a retry earned");
    budget.onRequest();
    assert.equal(budget.tryRetry(), true, "the tenth request earns one");
    assert.equal(budget.tryRetry(), false);
  });

  it("the budget never saves up more than the burst", () => {
    const budget = createRetryBudget({ ratio: 0.1, burst: 2 });
    for (let i = 0; i < 1_000; i++) budget.onRequest();
    assert.deepEqual([budget.tryRetry(), budget.tryRetry(), budget.tryRetry()], [true, true, false]);
  });
});

describe("error classes", () => {
  const status = (code: number, retryAfterMs?: number): AttemptFailure => ({ kind: "status", status: code, retryAfterMs });
  const cases: [string, AttemptFailure, { health: string; then: string; code: string }][] = [
    ["5xx that may pass: retry once", status(503), { health: "failure", then: "retry", code: "upstream_status" }],
    ["500 too", status(500), { health: "failure", then: "retry", code: "upstream_status" }],
    ["other 5xx: next target", status(501), { health: "failure", then: "next", code: "upstream_status" }],
    ["408 timeout: unhealthy", status(408), { health: "failure", then: "next", code: "upstream_status" }],
    ["400: our request is bad, stop", status(400), { health: "neutral", then: "stop", code: "upstream_rejected_request" }],
    ["422 too", status(422), { health: "neutral", then: "stop", code: "upstream_rejected_request" }],
    ["401: our key, not their health", status(401), { health: "neutral", then: "next", code: "upstream_status" }],
    ["403 too", status(403), { health: "neutral", then: "next", code: "upstream_status" }],
    ["404: our model name", status(404), { health: "neutral", then: "next", code: "upstream_status" }],
    ["429: our quota, not their health", status(429, 7_000), { health: "neutral", then: "next", code: "upstream_rate_limited" }],
    ["unreachable", { kind: "unreachable" }, { health: "failure", then: "next", code: "upstream_unreachable" }],
    [
      "first-token timeout at the provider's own limit",
      { kind: "first_token_timeout", afterMs: 8_000, cutByDeadline: false },
      { health: "failure", then: "next", code: "first_token_timeout" },
    ],
    [
      "first-token timeout cut short by the deadline: no evidence",
      { kind: "first_token_timeout", afterMs: 2_000, cutByDeadline: true },
      { health: "neutral", then: "next", code: "first_token_timeout" },
    ],
    [
      "stream broke before any text",
      { kind: "stream_broke", how: "upstream_connection_lost" },
      { health: "failure", then: "next", code: "upstream_connection_lost" },
    ],
    ["empty answer", { kind: "empty_answer" }, { health: "failure", then: "next", code: "upstream_empty_answer" }],
  ];
  for (const [name, failure, expected] of cases) {
    it(name, () => {
      const { health, then, code } = classify(failure);
      assert.deepEqual({ health, then, code }, expected);
    });
  }

  it("a 429 rests the provider for its Retry-After, within 1 s to 10 min", () => {
    assert.equal(classify(status(429, 7_000)).coolDownMs, 7_000);
    assert.equal(classify(status(429)).coolDownMs, DEFAULT_RATE_LIMIT_COOL_DOWN_MS);
    assert.equal(classify(status(429, 0)).coolDownMs, 1_000);
    assert.equal(classify(status(429, 86_400_000)).coolDownMs, 600_000);
    assert.equal(classify(status(503)).coolDownMs, undefined, "only a 429 rests the account");
  });

  it("a 429 rests the whole account unless the provider said the limit is this model's", () => {
    assert.equal(classify(status(429)).coolDownScope, "account");
    const oneModel: AttemptFailure = { kind: "status", status: 429, retryAfterMs: 7_000, limitScope: "model" };
    assert.deepEqual(classify(oneModel), { health: "neutral", then: "next", coolDownMs: 7_000, coolDownScope: "model", code: "upstream_rate_limited" });
  });
});

describe("health", () => {
  it("keeps one breaker per provider + model", () => {
    const health = createHealth({ minCalls: 1, random: () => 0.5 });
    const a = health.breaker({ providerName: "openrouter", model: "a" });
    assert.equal(health.breaker({ providerName: "openrouter", model: "a" }), a, "the same breaker each time");
    a.allow(0);
    a.record(0, "failure");
    assert.equal(a.state(0), "open");
    assert.equal(health.breaker({ providerName: "openrouter", model: "b" }).state(0), "closed", "other models are untouched");
    assert.equal(health.breaker({ providerName: "other", model: "a" }).state(0), "closed", "and the same model elsewhere");
  });

  it("rests a whole provider account, and never shortens a rest", () => {
    const health = createHealth();
    assert.equal(health.restingUntil("openrouter", 0), undefined);
    health.coolDown("openrouter", 5_000);
    health.coolDown("openrouter", 2_000);
    assert.equal(health.restingUntil("openrouter", 1_000), 5_000);
    assert.equal(health.restingUntil("ollama", 1_000), undefined);
    assert.equal(health.restingUntil("openrouter", 5_000), undefined, "over at its end");
  });

  it("rests one model without resting its account, and an account's rest covers all its models", () => {
    const health = createHealth();
    health.coolDown("openrouter", 5_000, "a");
    health.coolDown("openrouter", 2_000, "a");
    assert.equal(health.restingUntil("openrouter", 1_000, "a"), 5_000, "never shortened");
    assert.equal(health.restingUntil("openrouter", 1_000, "b"), undefined, "the other model is free");
    assert.equal(health.restingUntil("openrouter", 1_000), undefined, "and so is the account");
    assert.equal(health.restingUntil("other", 1_000, "a"), undefined, "and the same model elsewhere");
    health.coolDown("openrouter", 3_000);
    assert.equal(health.restingUntil("openrouter", 1_000, "b"), 3_000);
    assert.equal(health.restingUntil("openrouter", 1_000, "a"), 5_000, "the later of the two");
    assert.equal(health.restingUntil("openrouter", 3_000, "b"), undefined);
    assert.equal(health.restingUntil("openrouter", 5_000, "a"), undefined, "over at its end");
  });
});
