/**
 * Tiered routes (ADR 0010) in the console: the config reader takes them, the route card shows which
 * route each tier sends to and how the tier is chosen, the break panel and the sample data cope with
 * a route that has no targets of its own.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { breakWarning } from "@/app/(console)/playground/playground-view";
import { RouteChain } from "@/components/console/route-chain";
import type { ConfigView, RouteView } from "@/lib/contracts";
import { fixtureAttempts, shapeFrom } from "@/lib/server/fixtures";
import { toView } from "@/lib/server/config-file";

const plain = (name: string, models: string[]): RouteView => ({
  name,
  localOnly: true,
  maxOutputTokens: 512,
  deadlineMs: 30_000,
  personalData: "redact",
  onRefusal: "stop",
  targets: models.map((model) => ({ provider: "ollama", model, continuation: "prefill" })),
  tiers: null,
});
const tiered = (override: boolean): RouteView => ({
  ...plain("helpdesk", []),
  tiers: { fast: "helpdesk-fast", strong: "helpdesk-strong", scorer: "heuristic", threshold: 0.5, override },
});

describe("tiered routes in the console", () => {
  it("reads a tiered route with its strong tier's limits, as the gateway enforces them", () => {
    const view = toView(
      {
        providers: { ollama: { baseUrl: "http://localhost:11434/v1" } },
        routes: {
          helpdesk: { localOnly: true, difficulty: { tiers: { fast: "helpdesk-fast", strong: "helpdesk-strong" } } },
          "helpdesk-fast": { localOnly: true, maxOutputTokens: 512, targets: [{ provider: "ollama", model: "mistral" }] },
          "helpdesk-strong": { localOnly: true, maxOutputTokens: 4_096, deadlineMs: 300_000, targets: [{ provider: "ollama", model: "qwen3:8b" }] },
        },
      },
      "/config/tiers.json",
      new Date("2026-12-30T00:00:00Z"),
    );
    const route = view.routes.find((r) => r.name === "helpdesk");
    expect(route).toMatchObject({ targets: [], maxOutputTokens: 4_096, deadlineMs: 300_000, localOnly: true });
    expect(route?.tiers).toEqual({ fast: "helpdesk-fast", strong: "helpdesk-strong", scorer: "heuristic", threshold: 0.5, override: false });
    expect(view.routes.find((r) => r.name === "helpdesk-fast")?.tiers).toBeNull();
    // A provider is used by the routes that name it, not by the tiered route above them.
    expect(view.providers[0]?.routes).toEqual(["helpdesk-fast", "helpdesk-strong"]);
  });

  it("shows each tier's route and how the tier is picked, not an empty chain", () => {
    render(<RouteChain route={tiered(false)} />);
    const list = screen.getByRole("list", { name: /helpdesk: picks the fast or the strong route/ });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Fast · Scores under 0.5helpdesk-fast", "Strong · Scores 0.5 or morehelpdesk-strong"]);
    expect(screen.getByText(/Scored by the heuristic before the first token/)).toBeTruthy();
    expect(screen.getByText(/Callers can't pick the tier/)).toBeTruthy();
    expect(screen.getByText(/both tiers keep data on this machine/)).toBeTruthy();
  });

  it("names the header only when the route lets a key pick the tier", () => {
    render(<RouteChain route={tiered(true)} />);
    expect(screen.getByText(/--choose-tier may pick the tier with x-failoverlm-tier/)).toBeTruthy();
  });

  it("keeps the compact card to the two tiers", () => {
    const { container } = render(<RouteChain route={tiered(false)} compact />);
    expect(container.querySelectorAll("[data-tier]")).toHaveLength(2);
    expect(screen.queryByText(/Scored by/)).toBeNull();
  });

  it("warns that a break fires only when the picked tier sends to that model", () => {
    expect(breakWarning(tiered(false), "mistral")).toBe("helpdesk picks helpdesk-fast or helpdesk-strong per request, so this break fires only when the picked route sends to mistral.");
  });

  it("leaves tiered routes out of the sample data: attempts happen on the tiers' routes", () => {
    const view = { routes: [tiered(false), plain("helpdesk-fast", ["mistral"]), plain("helpdesk-strong", ["qwen3:8b"])], money: null } as unknown as ConfigView;
    const shape = shapeFrom(view);
    expect(Object.keys(shape.routes)).toEqual(["helpdesk-fast", "helpdesk-strong"]);
    const rows = fixtureAttempts(shape, Date.parse("2026-12-30T10:00:00Z"));
    expect(rows.some((row) => row.route === "helpdesk")).toBe(false);
  });
});
