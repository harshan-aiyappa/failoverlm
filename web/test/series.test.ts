import { describe, expect, it } from "vitest";
import type { Series } from "@/lib/contracts";
import { hasPoints, toBars, toLines } from "@/lib/series";

const s = (model: string, values: (number | null)[]): Series[number] => ({ labels: { model }, points: values.map((v, i) => [i * 60, v]) });

describe("toLines", () => {
  it("names lines by a label, sorted, and drops series with no sample", () => {
    const lines = toLines([s("primary", [1, 2]), s("backup", [0, 1]), s("mistral", [null, null])], "model");
    expect(lines.map((l) => l.key)).toEqual(["backup", "primary"]);
  });

  it("folds past eight series into one summed Other, never a ninth colour", () => {
    const many = Array.from({ length: 10 }, (_, i) => s(`m${i}`, [1, i]));
    const lines = toLines(many, "model");
    expect(lines).toHaveLength(8);
    const other = lines.at(-1);
    expect(other?.name).toBe("Other (3)");
    expect(other?.points).toEqual([
      [0, 3],
      [60, 7 + 8 + 9],
    ]);
  });

  it("gives status series their status tone", () => {
    expect(toLines([s("good", [1])].map((x) => ({ ...x, labels: { sli: "good" } })), "sli", { good: "good" })[0]?.tone).toBe("good");
  });

  it("knows when there is nothing to plot", () => {
    expect(hasPoints([])).toBe(false);
    expect(hasPoints(toLines([s("a", [null, 1])], "model"))).toBe(true);
  });
});

describe("toBars", () => {
  it("labels by the chosen labels, biggest first, zeros dropped", () => {
    const bars = toBars(
      [
        { labels: { model: "backup", result: "ok" }, value: 3 },
        { labels: { model: "primary", result: "ok" }, value: 9 },
        { labels: { model: "primary", result: "upstream_stalled" }, value: 0 },
      ],
      ["model", "result"],
    );
    expect(bars).toEqual([
      { label: "primary · ok", value: 9 },
      { label: "backup · ok", value: 3 },
    ]);
  });
});
