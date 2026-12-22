// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fixtureAttempts, fixtureKeys, queryAttempts, SAMPLE_SHAPE, shapeFrom } from "@/lib/server/fixtures";
import type { ConfigView } from "@/lib/contracts";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const all = { q: "", route: null, outcome: null, page: 0, pageSize: 25 };

describe("fixtures", () => {
  it("are synthetic by construction and the same on every load", () => {
    const rows = fixtureAttempts(SAMPLE_SHAPE, NOW);
    expect(rows.length).toBeGreaterThan(500);
    expect(rows.every((r) => r.requestId.startsWith("fx_") && r.attemptId.startsWith("fx_"))).toBe(true);
    expect(fixtureAttempts(SAMPLE_SHAPE, NOW)).toBe(rows);
    expect(fixtureKeys(SAMPLE_SHAPE, NOW).every((k) => k.prefix.startsWith("flm_live_fx"))).toBe(true);
  });

  it("use the connected config's names", () => {
    const view = {
      routes: [{ name: "relay", targets: [{ provider: "fake", model: "primary" }, { provider: "fake", model: "backup" }] }],
      money: { budgetBasis: "shadow", shadowPrice: { id: "s", inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 0 }, budgets: [{ tenant: "acme", dailyMicros: 1, features: [] }] },
    } as unknown as ConfigView;
    const shape = shapeFrom(view);
    const rows = fixtureAttempts(shape, NOW);
    expect(new Set(rows.map((r) => r.route))).toEqual(new Set(["relay"]));
    expect(new Set(rows.map((r) => r.model))).toEqual(new Set(["primary", "backup"]));
    expect(new Set(rows.map((r) => r.tenant))).toEqual(new Set(["acme"]));
    expect(rows.every((r) => r.costMicros === r.inputTokens)).toBe(true); // $1/M in, $0 out
  });

  it("filter, then page, on the server", () => {
    const rows = fixtureAttempts(SAMPLE_SHAPE, NOW);
    const broken = queryAttempts(rows, { ...all, outcome: "broken" });
    expect(broken.total).toBe(rows.filter((r) => r.outcome === "broken").length);
    expect(broken.rows.every((r) => r.outcome === "broken")).toBe(true);
    const page2 = queryAttempts(rows, { ...all, page: 1, pageSize: 10 });
    expect(page2.rows).toEqual(rows.slice(10, 20));
    const one = queryAttempts(rows, { ...all, q: rows[3]?.requestId ?? "" });
    expect(one.rows.every((r) => r.requestId === rows[3]?.requestId)).toBe(true);
  });
});
