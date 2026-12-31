import { describe, expect, it } from "vitest";
import { commandFilter } from "@/lib/command-filter";

const ROUTING = ["routes", "continuation", "prefill", "fallback"];

describe("commandFilter", () => {
  it("matches everything when nothing is typed", () => {
    expect(commandFilter("Overview", "")).toBe(1);
    expect(commandFilter("Overview", "   ")).toBe(1);
  });

  it("doesn't match letters scattered through other words (the fuzzy match it replaces)", () => {
    expect(commandFilter("Routing and failover", "dark", ROUTING)).toBe(0);
  });

  it("ranks a word in the label above the same word in the keywords", () => {
    const theme = commandFilter("theme dark", "dark");
    const settings = commandFilter("Settings", "dark", ["theme", "dark", "sources", "about"]);
    expect(theme).toBe(1);
    expect(settings).toBeGreaterThan(0);
    expect(settings).toBeLessThan(theme);
  });

  it("matches the start of a word, any case", () => {
    expect(commandFilter("Budgets and limits", "BUDG")).toBe(1);
    expect(commandFilter("Copy: list tenant keys", "list keys")).toBe(1);
  });

  it("needs every word typed", () => {
    expect(commandFilter("Budgets and limits", "budgets ollama")).toBe(0);
    expect(commandFilter("Budgets and limits", "rate limit", ["caps", "tenants", "rate limit"])).toBe(0.6);
  });

  it("still finds a match inside a word, ranked last", () => {
    const inside = commandFilter("Overview", "board", ["home", "dashboard", "slo"]);
    expect(inside).toBeGreaterThan(0);
    expect(inside).toBeLessThan(0.6);
  });
});
