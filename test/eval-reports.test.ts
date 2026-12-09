/**
 * The pieces behind the measurement reports: the statistics (S5) and the
 * cost-versus-quality chart (S7).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costQualitySvg } from "../scripts/charts/cost-quality.ts";
import type { ModelPoint } from "../scripts/charts/cost-quality.ts";
import { mcnemar, wilson } from "../scripts/evals/stats.ts";

describe("eval statistics", () => {
  it("gives Wilson intervals that stay inside 0–1 and widen for small samples", () => {
    const [low, high] = wilson(0, 10);
    assert.equal(low, 0);
    assert.ok(Math.abs(high - 0.2775) < 0.001);
    const [low40, high40] = wilson(32, 40);
    assert.ok(low40 > 0.64 && low40 < 0.66 && high40 > 0.89 && high40 < 0.91);
    assert.deepEqual(wilson(0, 0), [0, 0]);
  });

  it("gives exact McNemar p-values from the discordant pairs", () => {
    assert.equal(mcnemar(0, 0), 1);
    assert.equal(mcnemar(0, 6), 2 / 64);
    assert.equal(mcnemar(3, 3), 1);
  });
});

describe("the cost-versus-quality chart", () => {
  const point = (name: string, costPer1k: number, right: number): ModelPoint => ({ name, costPer1k, right, runs: 40, interval: wilson(right, 40), p50Ms: 4200 });
  const text = { title: "Accuracy against cost", subtitle: ["40 tickets"], xLabel: "Cost per 1,000 runs", yLabel: "All three right" };

  it("draws a dot, a label and a tooltip per model, with no broken numbers", () => {
    const svg = costQualitySvg([point("mistral", 0.21, 32), point("llama3", 0.24, 30), point("deepseek-coder", 0.3, 12)], text);
    for (const name of ["mistral", "llama3", "deepseek-coder"]) assert.equal(svg.split(`>${name}<`).length - 1, 2, `${name}: legend and label`);
    assert.equal((svg.match(/<title>/g) ?? []).length, 3);
    assert.ok(!svg.includes("NaN") && !svg.includes("Infinity"));
    assert.match(svg, /prefers-color-scheme: dark/);
  });

  it("puts a label on the left when the right would run across another model's interval", () => {
    // As measured: llama3 just left of mistral, at much the same accuracy.
    const svg = costQualitySvg([point("mistral", 0.0614, 32), point("llama3", 0.0526, 31), point("deepseek-coder", 0.0723, 17)], text);
    assert.match(svg, /text-anchor="end">llama3</);
    assert.match(svg, /text-anchor="start">mistral</);
  });

  it("joins a label to its dot when two models land on the same spot", () => {
    const svg = costQualitySvg([point("a", 0.2, 30), point("b", 0.2, 30)], text);
    assert.equal((svg.match(/class="leader"/g) ?? []).length, 1);
  });

  it("refuses a fourth model: the palette can't keep four apart on a scatter", () => {
    assert.throws(() => costQualitySvg([point("a", 1, 1), point("b", 1, 1), point("c", 1, 1), point("d", 1, 1)], text), /at most 3/);
  });
});
