import { describe, expect, it } from "vitest";
import { ago, count, microsToUsd, ms, percent, pricePerM, usd } from "@/lib/format";

describe("format", () => {
  it("counts in full under 10,000 and compact above", () => {
    expect(count(1284)).toBe("1,284");
    expect(count(12_900)).toBe("12.9K");
    expect(count(null)).toBe("—");
  });

  it("shows small dollar amounts with enough digits", () => {
    expect(usd(0)).toBe("$0.00");
    expect(usd(0.0071)).toBe("$0.0071");
    expect(usd(0.15)).toBe("$0.150");
    expect(usd(12.5)).toBe("$12.50");
    expect(microsToUsd(150_000)).toBe("$0.150");
    expect(pricePerM(600_000)).toBe("$0.600 / M");
  });

  it("formats durations and ratios", () => {
    expect(ms(840)).toBe("840 ms");
    expect(ms(7_800)).toBe("7.80 s");
    expect(ms(61_000)).toBe("61.0 s");
    expect(percent(0.995, 1)).toBe("99.5%");
    expect(percent(undefined)).toBe("—");
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(ago("2026-12-22T11:59:30Z", now)).toBe("30 seconds ago");
    expect(ago("2026-12-19T12:00:00Z", now)).toBe("3 days ago");
  });
});
