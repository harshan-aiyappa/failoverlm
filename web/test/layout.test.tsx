import { render, screen, within } from "@testing-library/react";
import type { EChartsCoreOption } from "echarts/core";
import { describe, expect, it, vi } from "vitest";
import { breakWarning } from "@/app/(console)/playground/playground-view";
import { Bars, labelWidth } from "@/components/charts/bars";
import type { ChartTheme } from "@/components/charts/theme";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { rowFrom } from "@/components/console/route-chain";
import type { RouteView } from "@/lib/contracts";

// The chart itself needs a real browser; here only the option Bars builds is checked.
const built: { build?: (theme: ChartTheme, width: number) => EChartsCoreOption } = {};
vi.mock("@/components/charts/echart", () => ({
  EChart: ({ build }: { build: (theme: ChartTheme, width: number) => EChartsCoreOption }) => {
    built.build = build;
    return null;
  },
}));

/** Regression checks for the batch 3 (layout) findings of the v1.1 console review. */

const route = (name: string, models: string[]): RouteView => ({
  name,
  localOnly: true,
  maxOutputTokens: 512,
  deadlineMs: 30_000,
  personalData: "allowed",
  onRefusal: "stop",
  targets: models.map((model) => ({ provider: "fake", model, continuation: "prefill" })) as RouteView["targets"],
  tiers: null,
});

describe("visual-7: a route chain turns into a row only where all of it fits", () => {
  it("needs more room for each target, and less without the link labels", () => {
    expect([1, 2, 3, 4, 6].map((n) => rowFrom(n, false))).toEqual(["lg", "lg", "3xl", "5xl", "5xl"]);
    expect([1, 2, 3, 4, 6].map((n) => rowFrom(n, true))).toEqual(["sm", "sm", "lg", "3xl", "3xl"]);
  });
});

describe("ux-13: the break panel says when a break would wait or never fire", () => {
  const relay = route("relay", ["primary", "backup", "last-resort"]);
  it("says nothing for the target that answers first", () => {
    expect(breakWarning(relay, "primary")).toBeNull();
    expect(breakWarning(undefined, "backup")).toBeNull();
  });
  it("names what has to break first", () => {
    expect(breakWarning(relay, "backup")).toBe("relay tries primary first; backup only answers if primary breaks.");
    expect(breakWarning(relay, "last-resort")).toBe("relay tries primary first; last-resort only answers if the 2 targets before it break.");
  });
  it("says when the route never calls the model", () => {
    expect(breakWarning(route("relay-instruction", ["primary", "backup"]), "last-resort")).toBe(
      "relay-instruction doesn't send to last-resort, so this break won't fire on relay-instruction.",
    );
  });
});

describe("visual-22 and VIS2-7: bar labels take 40% of a phone chart, half of a wider one, at most 280 px", () => {
  it("caps at 280 px, and gives an unmeasured chart 210 px", () => {
    expect(labelWidth(0)).toBe(210);
    expect(labelWidth(1000)).toBe(280);
    expect(labelWidth(480)).toBe(240);
    expect(labelWidth(320)).toBe(128);
  });

  it("is what Bars gives the axis labels, for the chart's own width", () => {
    render(<Bars bars={[{ label: "fake · primary · output", value: 12 }]} format={String} label="Tokens by model" />);
    const theme = { series: ["#000"], ink: "#000", ink2: "#000", axis: "#000", border: "#000", popover: "#fff", font: "sans-serif", motion: false } as unknown as ChartTheme;
    const axis = (width: number) => (built.build?.(theme, width) as { yAxis: { axisLabel: { width: number } } }).yAxis.axisLabel.width;
    expect(axis(326)).toBe(130);
    expect(axis(900)).toBe(280);
  });
});

describe("ux-18: DataTable's stacked view", () => {
  type Row = { name: string; n: number };
  const col = columnsFor<Row>();
  const columns = [col.accessor("name", { header: "Name" }), col.accessor("n", { header: "N" })];
  const data = [
    { name: "relay", n: 2 },
    { name: "hosted", n: 3 },
  ];

  it("renders one list item per row for phones, beside the table for wider screens", () => {
    render(<DataTable columns={columns} data={data} label="Routes" initialSort={[{ id: "n", desc: true }]} stacked={(row) => <span>{`${row.name}: ${row.n}`}</span>} />);
    const list = screen.getByRole("list", { name: "Routes" });
    expect(list).toHaveClass("sm:hidden");
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["hosted: 3", "relay: 2"]);
    expect(screen.getByRole("table", { name: "Routes" }).closest(".overflow-hidden")).toHaveClass("hidden", "sm:block");
  });

  it("says when there's nothing to list", () => {
    render(<DataTable columns={columns} data={[]} label="Routes" empty="No routes yet." stacked={(row) => row.name} />);
    expect(screen.queryByRole("list", { name: "Routes" })).not.toBeInTheDocument();
    expect(screen.getAllByText("No routes yet.").length).toBeGreaterThan(0);
  });

  it("keeps the plain table when no stacked view is given", () => {
    render(<DataTable columns={columns} data={data} label="Routes" />);
    expect(screen.queryByRole("list", { name: "Routes" })).not.toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Routes" }).closest(".overflow-hidden")).not.toHaveClass("hidden");
  });
});
