import { describe, expect, it } from "vitest";
import { describeBars, describeLines } from "@/components/charts/describe";

const perMinute = (v: number) => `${v}/min`;

describe("describeLines", () => {
  it("names the chart, each line's latest value and the peak", () => {
    const text = describeLines(
      "Failovers a minute by reason",
      [
        { key: "stall", name: "stall", points: [[1, 1], [2, 3], [3, null]] },
        { key: "reset", name: "reset", points: [[1, 0], [2, 1], [3, 2]] },
      ],
      perMinute,
    );
    expect(text).toBe("Failovers a minute by reason: line chart, 2 lines. Latest: stall 3/min; reset 2/min. Peak: stall 3/min. The table view lists every value.");
  });

  it("leaves the series name out of the peak when there is one line", () => {
    expect(describeLines("Spend", [{ key: "a", name: "a", points: [[1, 2], [2, 5]] }], perMinute)).toBe(
      "Spend: line chart, 1 line. Latest: a 5/min. Peak: 5/min. The table view lists every value.",
    );
  });

  it("says so when nothing is plotted, and skips lines with no point", () => {
    expect(describeLines("Spend", [], perMinute)).toBe("Spend: no data in this window.");
    expect(describeLines("Spend", [{ key: "a", name: "a", points: [[1, null]] }], perMinute)).toBe("Spend: no data in this window.");
  });

  it("names six lines, then counts the rest", () => {
    const lines = Array.from({ length: 8 }, (_, i) => ({ key: `m${i}`, name: `m${i}`, points: [[1, i]] as [number, number][] }));
    expect(describeLines("TTFT", lines, perMinute)).toContain("m5 5/min, and 2 more.");
  });
});

describe("describeBars", () => {
  it("lists bars largest first, whatever order they came in", () => {
    expect(
      describeBars(
        "Requests by outcome",
        [
          { label: "chat · failed", value: 2 },
          { label: "chat · ok", value: 30 },
        ],
        String,
      ),
    ).toBe("Requests by outcome: bar chart, 2 bars, largest first: chat · ok 30; chat · failed 2. The table view lists every value.");
  });

  it("says so when there are no bars", () => {
    expect(describeBars("Spend by route", [], String)).toBe("Spend by route: no data in this window.");
  });
});
