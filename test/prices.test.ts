import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costMicros } from "../src/money/prices.ts";
import { nextUtcMidnight, scopesFor, utcDay } from "../src/money/budget-store.ts";

const PRICE = { id: "ref", inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 };

describe("prices", () => {
  it("prices tokens in whole micro-dollars, rounded up so nothing is undercounted", () => {
    assert.equal(costMicros(PRICE, 1_000_000, 0), 150_000);
    assert.equal(costMicros(PRICE, 0, 1_000_000), 600_000);
    assert.equal(costMicros(PRICE, 1, 0), 1); // 0.15 of a micro-dollar
    assert.equal(costMicros(PRICE, 0, 0), 0);
    assert.equal(costMicros({ id: "free", inputMicrosPerMTok: 0, outputMicrosPerMTok: 0 }, 5_000, 5_000), 0);
  });

  it("stays exact past 2^53 in the intermediate product", () => {
    const steep = { id: "steep", inputMicrosPerMTok: 1_000_000_000, outputMicrosPerMTok: 1_000_000_000 };
    // 1e9 × 1e7 = 1e16 before dividing by a million: past Number's exact range.
    assert.equal(costMicros(steep, 10_000_000, 10_000_001), 20_000_001_000);
  });

  it("refuses token counts that aren't whole, positive numbers", () => {
    assert.throws(() => costMicros(PRICE, -1, 0), RangeError);
    assert.throws(() => costMicros(PRICE, 1.5, 0), RangeError);
    assert.throws(() => costMicros(PRICE, Number.NaN, 0), RangeError);
  });
});

describe("budget days", () => {
  const lateOn9Dec = Date.UTC(2026, 11, 9, 23, 59, 59, 999);
  it("are UTC days, and reset at the next UTC midnight", () => {
    assert.equal(utcDay(lateOn9Dec), "2026-12-09");
    assert.equal(nextUtcMidnight(lateOn9Dec), Date.UTC(2026, 11, 10));
    assert.equal(nextUtcMidnight(Date.UTC(2026, 11, 10)), Date.UTC(2026, 11, 11));
  });

  it("give a tenant scope, plus a feature scope only when that feature has its own cap", () => {
    const tenant = { name: "acme", dailyMicros: 1_000 };
    assert.deepEqual(
      scopesFor("fl:", lateOn9Dec, tenant, undefined).map((scope) => [scope.key, scope.capMicros, scope.label]),
      [["fl:budget:2026-12-09:t:acme", 1_000, "tenant acme"]],
    );
    const both = scopesFor("fl:", lateOn9Dec, tenant, { name: "search", dailyMicros: 200 });
    assert.deepEqual(
      both.map((scope) => [scope.key, scope.capMicros, scope.label]),
      [
        ["fl:budget:2026-12-09:t:acme", 1_000, "tenant acme"],
        ["fl:budget:2026-12-09:f:acme:search", 200, "feature acme/search"],
      ],
    );
    assert.equal(both[0]?.keyExpiresAtMs, Date.UTC(2026, 11, 12));
  });
});
