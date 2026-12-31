import { describe, expect, it } from "vitest";
import type { Series } from "@/lib/contracts";
import { hasPoints, toBars, toLines } from "@/lib/series";

const s = (model: string, values: (number | null)[]): Series[number] => ({ labels: { model }, points: values.map((v, i) => [i * 60, v]) });

describe("toLines", () => {
  it("names lines by a label, sorted, and drops series with no sample", () => {
    const lines = toLines([s("primary", [1, 2]), s("backup", [0, 1]), s("mistral", [null, null])], "model");
    expect(lines.map((l) => l.key)).toEqual(["backup", "primary"]);
  });

  it("folds past five series into one summed Other, never a sixth colour", () => {
    const many = Array.from({ length: 10 }, (_, i) => s(`m${i}`, [1, i]));
    const lines = toLines(many, "model");
    expect(lines).toHaveLength(5);
    const other = lines.at(-1);
    expect(other?.name).toBe("Other (6)");
    expect(other?.points).toEqual([
      [0, 6],
      [60, 4 + 5 + 6 + 7 + 8 + 9],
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
    // ux-5: plain words on the bar, the machine values kept for the table view.
    expect(bars).toEqual([
      { label: "primary · answered", raw: "primary · ok", value: 9 },
      { label: "backup · answered", raw: "backup · ok", value: 3 },
    ]);
  });

  it("visual-23: keeps bars with equal values in one order, whatever order they arrive in", () => {
    const rows = [
      { labels: { model: "primary" }, value: 5 },
      { labels: { model: "backup" }, value: 5 },
    ];
    expect(toBars(rows, ["model"]).map((b) => b.label)).toEqual(["backup", "primary"]);
    expect(toBars([...rows].reverse(), ["model"]).map((b) => b.label)).toEqual(["backup", "primary"]);
  });

  it("ux-25: folds bars past the limit into one Other bar instead of dropping them", () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({ labels: { route: `r${String(i).padStart(2, "0")}` }, value: 20 - i }));
    const bars = toBars(rows, ["route"]);
    expect(bars).toHaveLength(12);
    expect(bars.at(-1)).toEqual({ label: "Other (3)", value: 9 + 8 + 7 });
  });
});

describe("plain names", () => {
  it("ux-5: names a line in plain words, keeping its raw value as the key (so the colour) and for the table", () => {
    const [line] = toLines([{ labels: { reason: "upstream_stalled" }, points: [[0, 1]] }], "reason");
    expect(line).toMatchObject({ key: "upstream_stalled", name: "stalled", raw: "upstream_stalled" });
    const [model] = toLines([s("primary", [1])], "model");
    expect(model?.name).toBe("primary");
    expect(model?.raw).toBeUndefined();
  });
});
