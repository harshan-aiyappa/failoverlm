import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { capDigits, capRows, smallestCap, spentTodayHint } from "@/app/(console)/budgets/budgets-view";
import { modelsLead } from "@/app/(console)/models/models-view";
import { ProviderCounts } from "@/app/(console)/providers/providers-view";
import { checkedWhen } from "@/app/(console)/settings/settings-view";
import { ConfigCaveat } from "@/components/console/config-caveat";
import { Freshness } from "@/components/console/freshness";
import type { ConfigView } from "@/lib/contracts";
import { clock, microsToUsd, plural } from "@/lib/format";
import { METHOD, shortLabel, spendBasis } from "@/lib/labels";

/** The console's words: one term per thing, plain names for machine values, and only claims that hold. */
describe("labels", () => {
  it("names machine values plainly and leaves names it doesn't know as they are", () => {
    expect(shortLabel("outcome", "ok")).toBe("answered");
    expect(shortLabel("result", "skipped_circuit_open")).toBe("skipped (breaker)");
    expect(shortLabel("reason", "upstream_connection_lost")).toBe("connection lost");
    expect(shortLabel("method", "prefill")).toBe("continues the text");
    expect(shortLabel("model", "ok")).toBe("ok");
    expect(shortLabel("outcome", "something_new")).toBe("something_new");
  });

  it("words the failover method one way, present and past", () => {
    expect(METHOD.prefill).toEqual({ does: "continues the text", did: "continued the text" });
  });

  it("says spend is counted as budgets count it, never a bill", () => {
    expect(spendBasis("shadow")).toBe("at the shadow price, not a bill");
    expect(spendBasis("real")).toBe("at the config's prices: an estimate, not a bill");
    expect(spendBasis(undefined)).toBe("counted as budgets count it, not a bill");
  });
});

describe("format", () => {
  it("makes the noun follow the count", () => {
    expect(plural(1, "route")).toBe("1 route");
    expect(plural(2, "provider")).toBe("2 providers");
    expect(plural(0, "target")).toBe("0 targets");
  });

  it("writes a clock time with seconds, 24-hour", () => {
    expect(clock("2026-12-23T00:00:07.000Z")).toMatch(/^\d{2}:\d{2}:07$/);
  });

  it("fixes the decimals when asked, so a column lines up", () => {
    expect(microsToUsd(100_000, 4)).toBe("$0.1000");
    expect(microsToUsd(5_000, 4)).toBe("$0.0050");
  });
});

const money = (caps: number[]): ConfigView["money"] => ({
  budgetBasis: "shadow",
  shadowPrice: null,
  budgets: [{ tenant: "acme", dailyMicros: caps[0] ?? 0, features: caps.slice(1).map((dailyMicros, i) => ({ feature: `f${i}`, dailyMicros })) }],
});

describe("budgets", () => {
  it("prints every cap in a column at one precision", () => {
    expect(capDigits(capRows(money([100_000, 20_000, 5_000])))).toBe(4);
    expect(capDigits(capRows(money([5_000_000])))).toBe(2);
  });

  it("says 'below every cap' only when all tenants together are under the smallest one", () => {
    const smallest = smallestCap(money([100_000, 20_000]));
    expect(smallest).toBe(20_000);
    expect(spentTodayHint(0.01, smallest)).toMatch(/^Below every cap\. All tenants together, settled spend only/);
    expect(spentTodayHint(0.02, smallest)).toMatch(/^All tenants together/);
    expect(spentTodayHint(null, smallest)).toMatch(/^All tenants together/);
    expect(spentTodayHint(0, null)).toMatch(/^All tenants together/);
    expect(smallestCap(null)).toBeNull();
  });
});

describe("pages", () => {
  it("leads Models with the route names a caller sends", () => {
    expect(modelsLead(["relay", "relay-instruction"])).toBe(
      "Callers put a route name in the request's model field (relay, relay-instruction). These are the targets those routes send to, where each runs, and its price per million tokens.",
    );
    expect(modelsLead(null)).toMatch(/^Callers put a route name in the request's model field\. /);
  });

  it("puts a provider's failures beside its answers, leaving out attempts the caller walked away from", () => {
    render(<ProviderCounts behaviour={{ attempts: 12, ok: 8, failed: 2, closed: 2, skipped: 3 }} />);
    const fact = (label: string) => screen.getByText(label).parentElement?.textContent;
    expect(fact("Attempts")).toBe("Attempts122 caller left");
    expect(fact("Answered")).toBe("Answered80.0%");
    expect(fact("Failed")).toBe("Failed2 (20.0%)");
    expect(fact("Skipped")).toBe("Skipped3breaker open or no budget");
  });

  it("says 'just now' for a fresh check, then how long ago", () => {
    const now = Date.parse("2026-12-23T10:00:30Z");
    expect(checkedWhen("2026-12-23T10:00:25Z", now)).toBe("just now");
    expect(checkedWhen("2026-12-23T10:00:00Z", now)).toBe("30 seconds ago");
  });

  it("dates the config it shows and says the gateway runs what it started with", () => {
    render(<ConfigCaveat modifiedAt="2026-12-23T10:00:00Z" />);
    expect(screen.getByText(/the gateway runs the config it started with/).textContent).toMatch(/^Config as saved at \d{2} Dec, \d{2}:\d{2}:00;/);
  });

  it("shows when the numbers were read, and nothing before the first read", () => {
    const { container, rerender } = render(<Freshness data={undefined} />);
    expect(container.textContent).toBe("");
    rerender(<Freshness data={{ state: "ok", source: "prometheus", fetchedAt: "2026-12-23T10:33:11Z", data: null }} />);
    expect(container.textContent).toMatch(/^as of \d{2}:\d{2}:11$/);
  });
});
