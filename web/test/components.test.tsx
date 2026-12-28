import type { UseQueryResult } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CopyCommand } from "@/components/console/copy-command";
import { columnsFor, DataTable } from "@/components/console/data-table";
import { DataState } from "@/components/console/data-state";
import type { Envelope } from "@/lib/contracts";

const query = <T,>(over: Partial<UseQueryResult<Envelope<T>>>) =>
  ({ isPending: false, isError: false, isFetching: false, isPlaceholderData: false, refetch: async () => ({}), ...over }) as unknown as UseQueryResult<Envelope<T>>;

describe("DataState", () => {
  it("shows the data with its source", () => {
    render(<DataState query={query<number>({ data: { state: "ok", source: "prometheus", fetchedAt: "", data: 42 } })}>{(n, meta) => <p>{`${n} from ${meta.source}`}</p>}</DataState>);
    expect(screen.getByText("42 from prometheus")).toBeInTheDocument();
  });

  it("says a source isn't connected, and how to connect it", () => {
    render(
      <DataState query={query<number>({ data: { state: "not_connected", source: "prometheus", reason: "No metrics store is connected.", howToConnect: "Set FAILOVERLM_PROMETHEUS_URL." } })}>
        {() => <p>never</p>}
      </DataState>,
    );
    expect(screen.getByText("No metrics store is connected.")).toBeInTheDocument();
    expect(screen.queryByText("never")).not.toBeInTheDocument();
  });

  it("explains a missing endpoint instead of drawing anything", () => {
    render(<DataState query={query<number>({ data: { state: "missing_endpoint", gap: "request-log" } })}>{() => <p>never</p>}</DataState>);
    expect(screen.getByRole("note", { name: /request log/i })).toHaveTextContent("GET /v1/admin/attempts");
  });

  it("shows the source's error with a retry", () => {
    render(<DataState query={query<number>({ data: { state: "error", source: "prometheus", message: "query timed out" } })}>{() => <p>never</p>}</DataState>);
    expect(screen.getByText("query timed out")).toBeInTheDocument();
    // A refused connection lands here too, so the title mustn't say Prometheus answered.
    expect(screen.getByText("No numbers from Prometheus")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again|retry/i })).toBeInTheDocument();
  });

  // F-28's review (MOT-2): a skeleton that is the content's own component is updated when the data
  // arrives, not built again, so its cells don't play their entrance twice.
  it("keeps a skeleton of the same component when the data arrives, instead of building it again", () => {
    const Cell = ({ n }: { n?: number }) => <p data-testid="cell">{n ?? "…"}</p>;
    const { rerender } = render(<DataState query={query<number>({ isPending: true })} skeleton={<Cell />}>{(n) => <Cell n={n} />}</DataState>);
    const before = screen.getByTestId("cell");
    rerender(<DataState query={query<number>({ data: { state: "ok", source: "prometheus", fetchedAt: "", data: 7 } })} skeleton={<Cell />}>{(n) => <Cell n={n} />}</DataState>);
    expect(screen.getByTestId("cell")).toBe(before);
    expect(before).toHaveTextContent("7");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("is busy while loading", () => {
    render(<DataState query={query<number>({ isPending: true })}>{() => <p>never</p>}</DataState>);
    // A status with words, not an aria-label on a plain div (which screen readers ignore).
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
  });
});

describe("CopyCommand", () => {
  it("copies the command", async () => {
    const user = userEvent.setup();
    render(<CopyCommand command="npm run keys -- list" label="Command to list keys" />);
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("npm run keys -- list");
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });
});

describe("DataTable", () => {
  type Row = { name: string; n: number };
  const col = columnsFor<Row>();
  const columns = [col.accessor("name", { header: "Name" }), col.accessor("n", { header: "N" })];
  const data = [
    { name: "relay", n: 2 },
    { name: "relay-instruction", n: 1 },
    { name: "hosted", n: 3 },
  ];

  it("searches and sorts", async () => {
    const user = userEvent.setup();
    render(<DataTable columns={columns} data={data} label="Routes" searchLabel="Search routes" />);
    await user.type(screen.getByRole("searchbox", { name: /search routes/i }), "relay");
    expect(screen.getAllByRole("row")).toHaveLength(3); // header + 2
    const name = screen.getByRole("button", { name: /^Name/ });
    await user.click(name);
    expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("relay2");
    await user.click(name);
    expect(screen.getByRole("columnheader", { name: /^Name/ })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("relay-instruction");
  });
});
