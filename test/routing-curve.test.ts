/**
 * The routing-curve arithmetic behind the threshold curves (scripts/evals/curve.ts):
 * PGR, CPT and APGR on tables small enough to check by hand.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pointAt, routingCurve } from "../scripts/evals/curve.ts";
import type { CurveItem } from "../scripts/evals/curve.ts";

const item = (id: string, score: number, fastRight: boolean, strongRight: boolean): CurveItem => ({ id, score, fastRight, strongRight, fastCost: 1, strongCost: 10, fastMs: 100, strongMs: 1_000 });

describe("the routing curve", () => {
  // Four items: fast gets a and b right, strong gets all but b; c and d are where strong helps.
  const items = [item("a", 0.1, true, true), item("b", 0.2, true, false), item("c", 0.8, false, true), item("d", 0.9, false, true)];

  it("puts all fast, all strong and the oracle at the ends", () => {
    const curve = routingCurve(items);
    assert.deepEqual([curve.n, curve.allFast, curve.allStrong, curve.oracle], [4, 0.5, 0.75, 1]);
    const first = curve.points[0];
    const last = curve.points.at(-1);
    assert.deepEqual([first?.threshold, first?.strongShare, first?.quality, first?.pgr], [Infinity, 0, 0.5, 0]);
    assert.deepEqual([last?.threshold, last?.strongShare, last?.quality, last?.pgr], [0.1, 1, 0.75, 1]);
  });

  it("counts PGR above 1 when the scorer keeps strong away from the item it gets wrong", () => {
    // At 0.8, c and d go strong: 4 of 4 right, a gap of 1 recovered twice over.
    const point = pointAt(items, 0.8);
    assert.deepEqual([point.strongCount, point.right, point.pgr], [2, 4, 2]);
    assert.equal(point.meanCost, (1 + 1 + 10 + 10) / 4);
    assert.equal(point.meanMs, (100 + 100 + 1_000 + 1_000) / 4);
  });

  it("finds CPT on the points and APGR under the lines between them", () => {
    const curve = routingCurve(items);
    // Shares and PGRs: (0, 0), (0.25, 1), (0.5, 2), (0.75, 1), (1, 1).
    assert.deepEqual(curve.points.map((point) => [point.strongShare, point.pgr]), [[0, 0], [0.25, 1], [0.5, 2], [0.75, 1], [1, 1]]);
    assert.equal(curve.cpt50, 0.25);
    assert.equal(curve.cpt80, 0.25);
    assert.equal(curve.apgr, 0.25 * 0.5 + 0.25 * 1.5 + 0.25 * 1.5 + 0.25 * 1);
  });

  it("puts ties at one threshold: they go strong together", () => {
    const tied = [item("a", 0.5, true, true), item("b", 0.5, false, true), item("c", 0.1, true, true)];
    assert.deepEqual(routingCurve(tied).points.map((point) => point.strongCount), [0, 2, 3]);
  });

  it("has no PGR when strong is no better than fast", () => {
    const flat = [item("a", 0.1, true, true), item("b", 0.9, false, false)];
    const curve = routingCurve(flat);
    assert.equal(curve.points[1]?.pgr, undefined);
    assert.deepEqual([curve.apgr, curve.cpt50, curve.cpt80], [undefined, undefined, undefined]);
  });

  it("refuses an empty table", () => {
    assert.throws(() => routingCurve([]), /no items/);
  });
});
