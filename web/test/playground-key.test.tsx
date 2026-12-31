import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlaygroundView } from "@/app/(console)/playground/playground-view";
import type { ConfigView } from "@/lib/contracts";
import { keys } from "@/lib/query-keys";

beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
afterEach(() => vi.unstubAllGlobals());

const config = (auth: ConfigView["auth"]): ConfigView => ({
  file: "gateway.json",
  modifiedAt: "2026-12-23T00:00:00Z",
  gatewayListen: null,
  providers: [],
  routes: [{ name: "relay", localOnly: true, maxOutputTokens: 256, deadlineMs: 30_000, personalData: "allow", onRefusal: "stop", targets: [{ provider: "fake", model: "primary", continuation: "prefill" }], tiers: null }],
  prices: [],
  money: null,
  auth,
  prompts: [],
});

function show(auth: ConfigView["auth"]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, { state: "ok", source: "config", fetchedAt: "2026-12-23T00:00:00Z", data: config(auth) });
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <PlaygroundView />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

// ux-15: with keys on, a first Send without a key is a 401, so the Key field can't hide in "More options".
it("shows the Key field up front when the gateway checks keys", () => {
  show({ cacheMs: 30_000 });
  expect(screen.getByLabelText("Key")).toBeVisible();
  expect(screen.getByText(/^This gateway checks keys: paste a tenant key\./)).toBeInTheDocument();
});

it("keeps the Key field in More options when keys are off", () => {
  show(null);
  expect(screen.queryByLabelText("Key")).toBeNull();
});
