import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { KeysView } from "@/app/(console)/keys/keys-view";
import type { KeyRow, Source } from "@/lib/contracts";
import { keys } from "@/lib/query-keys";

const rows: KeyRow[] = [
  { id: "k1", prefix: "flm_live_Ab12Cd34", tenant: "acme", routes: null, ratePerMinute: 60, label: "app", createdAt: "2026-12-01T00:00:00Z", expiresAt: null, revokedAt: null },
  { id: "k2", prefix: "flm_live_Zz98Yy76", tenant: "acme", routes: null, ratePerMinute: null, label: "old", createdAt: "2026-11-01T00:00:00Z", expiresAt: null, revokedAt: "2026-11-20T00:00:00Z" },
];

/** The keys page with its data already in the cache (no network): `source` says where the rows came from. */
function renderKeys(source: Source) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(keys.apiKeys, { state: "ok", source, fetchedAt: "2026-12-22T00:00:00Z", data: rows, note: "Development fixture" });
  client.setQueryData(keys.config, { state: "not_connected", source: "config", reason: "No config file is connected." });
  render(
    <QueryClientProvider client={client}>
      <KeysView />
    </QueryClientProvider>,
  );
}

describe("KeysView", () => {
  it("offers no Revoke on fixture rows: they aren't keys in the store", () => {
    renderKeys("fixture");
    expect(screen.getByRole("table", { name: "Keys" })).toHaveTextContent("flm_live_Ab12Cd34");
    expect(screen.queryByRole("button", { name: /^Revoke flm_live_/ })).not.toBeInTheDocument();
  });

  it("from a live key list, Revoke on an active key fills the revoke command; a revoked key has none", async () => {
    const user = userEvent.setup();
    renderKeys("gateway");
    expect(screen.queryByRole("button", { name: "Revoke flm_live_Zz98Yy76" })).not.toBeInTheDocument();
    // The phone list (shown below sm; jsdom draws both) carries the same action as the table.
    expect(within(screen.getByRole("list", { name: "Keys" })).getByRole("button", { name: "Revoke flm_live_Ab12Cd34" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("table", { name: "Keys" })).getByRole("button", { name: "Revoke flm_live_Ab12Cd34" }));
    expect(screen.getByLabelText("Key prefix or id")).toHaveValue("flm_live_Ab12Cd34");
    expect(screen.getByLabelText("Command to revoke the key")).toHaveTextContent(/npm run keys -- revoke flm_live_Ab12Cd34$/);
  });
});
