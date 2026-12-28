import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlaygroundView } from "@/app/(console)/playground/playground-view";
import { applyEvent, newRun } from "@/lib/playground";
import { keys } from "@/lib/query-keys";
import type { StreamEvent } from "@/lib/sse";
import { useConsoleStore } from "@/lib/store";

beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
afterEach(() => {
  vi.unstubAllGlobals();
  useConsoleStore.setState({ runs: [] });
});

/** A run still streaming, after `backup` took over from `primary` part way through. */
function streamingAfterHandover() {
  const events: StreamEvent[] = [
    { type: "text", model: "primary", text: "A gateway " },
    { type: "failover", model: "backup", failover: { from: "fake/primary", to: "fake/backup", method: "prefill", reason: "upstream_stalled", seenChars: 10 } },
    { type: "text", model: "backup", text: "earns its keep" },
  ];
  return events.reduce((run, event, i) => applyEvent(run, event, i * 100), newRun("r1", "relay", "hi", 0));
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.config, {
    state: "ok",
    source: "config",
    fetchedAt: "2026-12-28T00:00:00Z",
    data: { file: "gateway.json", modifiedAt: "2026-12-28T00:00:00Z", gatewayListen: null, providers: [], routes: [], prices: [], money: null, auth: null, prompts: [] },
  });
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <PlaygroundView />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

// visual-8: the hand-over lands: the switch glyph in the chip and the model chain, the chip draws in,
// a ring fades once on the answer box, and the caret carries on in violet.
it("marks a hand-over with the switch glyph, a one-shot ring and a violet caret", () => {
  useConsoleStore.setState({ runs: [streamingAfterHandover()] });
  const { container } = show();
  const chip = container.querySelector("[data-handover]");
  expect(chip).toHaveClass("animate-draw-in");
  expect(chip?.querySelector("svg")).not.toBeNull();
  expect(chip?.textContent).toContain("backup");
  expect(container.querySelector(".animate-ring-fade")).not.toBeNull();
  expect(container.querySelector("[data-caret]")).toHaveClass("bg-failover");
  // The model chain: primary, the glyph, backup (no arrow character).
  const chain = container.querySelector("p.font-mono");
  expect(chain?.querySelectorAll("svg")).toHaveLength(1);
  expect(chain?.textContent).toBe("primarybackup");
});

it("keeps the caret cyan and draws no ring before any hand-over", () => {
  const run = applyEvent(newRun("r2", "relay", "hi", 0), { type: "text", model: "primary", text: "A gateway" }, 0);
  useConsoleStore.setState({ runs: [run] });
  const { container } = show();
  expect(container.querySelector("[data-caret]")).toHaveClass("bg-signal");
  expect(container.querySelector(".animate-ring-fade")).toBeNull();
  expect(container.querySelector("[data-handover]")).toBeNull();
});
