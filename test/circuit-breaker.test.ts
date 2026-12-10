/**
 * The spec for exercise 2: the circuit breaker (src/routing/circuit-breaker.ts).
 *
 * Time is a number passed in, so nothing here sleeps. Unless a test says
 * otherwise, the breaker trips at ≥ 50% failures over ≥ 10 calls in 30 s and
 * cools down for 30 s, and random() is 0.5, which makes the jitter factor
 * exactly 1 (0.8 + 0.4 × 0.5).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCircuitBreaker } from "../src/routing/circuit-breaker.ts";
import type { BreakerOptions, CallOutcome, CircuitBreaker } from "../src/routing/circuit-breaker.ts";

const SPEC: BreakerOptions = {
  windowMs: 30_000,
  minCalls: 10,
  failureRate: 0.5,
  coolDownMs: 30_000,
  maxCoolDownMs: 300_000,
  random: () => 0.5,
};

function breaker(overrides: Partial<BreakerOptions> = {}): CircuitBreaker {
  return createCircuitBreaker({ ...SPEC, ...overrides });
}

/** `count` calls at time `at`, each let through by allow() and then recorded. */
function calls(b: CircuitBreaker, at: number, outcome: CallOutcome, count: number): void {
  for (let i = 0; i < count; i++) {
    assert.equal(b.allow(at), true, `call ${i + 1} at ${at} should be allowed`);
    b.record(at, outcome);
  }
}

/** Ten failures at `at`: opens a closed breaker with the spec's settings. */
function trip(b: CircuitBreaker, at: number): void {
  calls(b, at, "failure", 10);
  assert.equal(b.state(at), "open");
}

/** Lets the probe through at `at` and records its outcome at `at + 500`. */
function probe(b: CircuitBreaker, at: number, outcome: CallOutcome): void {
  assert.equal(b.state(at), "half_open");
  assert.equal(b.allow(at), true, "the probe should be allowed");
  b.record(at + 500, outcome);
}

describe("closed", () => {
  it("starts closed and lets every call through", () => {
    const b = breaker();
    assert.equal(b.state(0), "closed");
    calls(b, 0, "success", 50);
    assert.equal(b.state(0), "closed");
  });

  it("does not trip below the minimum volume, even when every call fails", () => {
    const b = breaker();
    calls(b, 0, "failure", 9);
    assert.equal(b.state(0), "closed");
    assert.equal(b.allow(0), true);
  });

  it("trips at the threshold once the window holds the minimum volume", () => {
    const b = breaker();
    calls(b, 0, "success", 5);
    calls(b, 0, "failure", 5);
    assert.equal(b.state(0), "open");
    assert.equal(b.allow(0), false);
  });

  it("stays closed below the threshold", () => {
    const b = breaker();
    calls(b, 0, "success", 6);
    calls(b, 0, "failure", 4);
    assert.equal(b.state(0), "closed");
  });

  it("counts every call in the window, not only the last minCalls", () => {
    const b = breaker();
    calls(b, 0, "success", 6);
    calls(b, 0, "failure", 5);
    assert.equal(b.state(0), "closed", "5 of 11 is under 50%");
    calls(b, 0, "failure", 1);
    assert.equal(b.state(0), "open", "6 of 12 is 50%");
  });

  it("counts calls inside the window", () => {
    const b = breaker();
    calls(b, 0, "failure", 9);
    calls(b, 29_000, "failure", 1);
    assert.equal(b.state(29_000), "open");
  });

  it("forgets calls older than the window", () => {
    const b = breaker();
    calls(b, 0, "failure", 9);
    calls(b, 31_000, "failure", 1);
    assert.equal(b.state(31_000), "closed", "only 1 call is left in the window");
  });
});

describe("open", () => {
  it("refuses every call until the cool-down ends", () => {
    const b = breaker();
    trip(b, 0);
    assert.equal(b.allow(1), false);
    assert.equal(b.allow(29_999), false);
    assert.equal(b.state(29_999), "open");
    assert.equal(b.state(30_000), "half_open");
  });

  it("says when the probe will be let through, and only while open (checkpoint 1: Retry-After)", () => {
    const b = breaker();
    assert.equal(b.reopensAt(0), undefined, "closed");
    trip(b, 0);
    assert.equal(b.reopensAt(1), 30_000);
    assert.equal(b.reopensAt(30_000), undefined, "half-open: the probe can go now");
  });

  it("ignores outcomes recorded while open (calls that started before it opened)", () => {
    const b = breaker();
    trip(b, 0);
    for (let i = 0; i < 20; i++) b.record(1_000, "success");
    assert.equal(b.state(1_000), "open", "late successes don't close it");
    b.record(29_000, "failure");
    assert.equal(b.state(30_000), "half_open", "late failures don't stretch the cool-down");
  });
});

describe("half-open", () => {
  it("lets exactly one probe through", () => {
    const b = breaker();
    trip(b, 0);
    assert.equal(b.allow(30_000), true);
    assert.equal(b.allow(30_000), false, "a second call while the probe is out");
    assert.equal(b.allow(45_000), false, "still waiting for the probe");
    assert.equal(b.state(45_000), "half_open");
  });

  it("state() only looks: it never uses up the probe", () => {
    const b = breaker();
    trip(b, 0);
    assert.equal(b.state(30_000), "half_open");
    assert.equal(b.state(30_000), "half_open");
    assert.equal(b.allow(30_000), true);
  });

  it("a successful probe closes it", () => {
    const b = breaker();
    trip(b, 0);
    probe(b, 30_000, "success");
    assert.equal(b.state(30_500), "closed");
    assert.equal(b.allow(30_500), true);
  });

  it("a successful probe empties the window, so the old failures can't trip it again", () => {
    const b = breaker({ coolDownMs: 10_000 }); // the old failures are still inside the 30 s window
    trip(b, 0);
    probe(b, 10_000, "success");
    calls(b, 10_600, "failure", 1);
    assert.equal(b.state(10_600), "closed");
  });

  it("a failed probe reopens it with double the cool-down, timed from the failure", () => {
    const b = breaker();
    trip(b, 0);
    probe(b, 30_000, "failure"); // recorded at 30_500
    assert.equal(b.state(30_500), "open");
    assert.equal(b.allow(30_500), false);
    assert.equal(b.state(90_499), "open");
    assert.equal(b.state(90_500), "half_open");
  });

  it("keeps doubling on each failed probe, up to the cap", () => {
    const b = breaker({ maxCoolDownMs: 100_000 });
    trip(b, 0); // open 30 s
    probe(b, 30_000, "failure"); // open 60 s from 30_500
    probe(b, 90_500, "failure"); // 120 s, capped to 100 s, from 91_000
    assert.equal(b.state(190_999), "open");
    probe(b, 191_000, "failure"); // still 100 s, from 191_500
    assert.equal(b.state(291_499), "open");
    assert.equal(b.state(291_500), "half_open");
  });

  it("a successful probe resets the cool-down to the base", () => {
    const b = breaker();
    trip(b, 0);
    probe(b, 30_000, "failure"); // open 60 s from 30_500
    probe(b, 90_500, "success"); // closed at 91_000
    trip(b, 100_000);
    assert.equal(b.state(129_999), "open");
    assert.equal(b.state(130_000), "half_open", "30 s again, not 120 s");
  });
});

describe("jitter", () => {
  it("spreads each open period by ±20% using random()", () => {
    const low = breaker({ random: () => 0 }); // factor 0.8
    trip(low, 0);
    assert.equal(low.state(23_900), "open");
    assert.equal(low.state(24_100), "half_open");

    const high = breaker({ random: () => 0.75 }); // factor 1.1
    trip(high, 0);
    assert.equal(high.state(32_900), "open");
    assert.equal(high.state(33_100), "half_open");
  });

  it("defaults: ≥ 50% of ≥ 10 calls, then open for 24 to 36 s", () => {
    const b = createCircuitBreaker();
    calls(b, 0, "failure", 9);
    assert.equal(b.state(0), "closed");
    calls(b, 0, "failure", 1);
    assert.equal(b.state(23_999), "open");
    assert.equal(b.state(36_000), "half_open");
  });
});
