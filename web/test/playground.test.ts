import { describe, expect, it } from "vitest";
import { applyEvent, explainRefusal, failRun, finishRun, humanReason, newRun, resetTime, stopRun } from "@/lib/playground";
import type { StreamEvent } from "@/lib/sse";

const run = () => newRun("r1", "relay", "hi", 0);
const play = (events: StreamEvent[]) => events.reduce((r, e, i) => applyEvent(r, e, i * 100), run());

describe("a run", () => {
  it("records first words, a failover and the model that carried on", () => {
    const r = play([
      { type: "text", model: "primary", text: "A gateway " },
      { type: "text", model: "primary", text: "earns" },
      { type: "failover", model: "backup", failover: { from: "fake/primary", to: "fake/backup", method: "prefill", reason: "upstream_stalled", seenChars: 15 } },
      { type: "text", model: "backup", text: " its keep." },
      { type: "usage", input: 10, output: 20, estimated: true },
      { type: "finish", reason: "stop" },
      { type: "done" },
    ]);
    const done = finishRun(r, 900);
    expect(done.text).toBe("A gateway earns its keep.");
    expect(done.segments).toEqual([
      { model: "primary", from: 0 },
      { model: "backup", from: 15, handover: { from: "fake/primary", to: "fake/backup", method: "prefill", reason: "upstream_stalled", seenChars: 15 } },
    ]);
    expect(done.events.map((e) => e.kind)).toEqual(["sent", "first-token", "failover", "finished"]);
    expect(done.usage).toEqual({ input: 10, output: 20, estimated: true });
    expect(done.status).toBe("done");
  });

  it("fails on an error event and isn't then marked complete", () => {
    const r = finishRun(play([{ type: "error", message: "every target failed", code: "no_target_available" }]), 500);
    expect(r.status).toBe("failed");
    expect(r.events.at(-1)?.kind).toBe("error");
  });

  it("can be stopped, and a refusal says why", () => {
    expect(stopRun(run(), 50).status).toBe("stopped");
    const failed = failRun(run(), 10, "Too many requests", 429);
    expect(failed.httpStatus).toBe(429);
    expect(failed.events.at(-1)?.label).toBe("The gateway said 429");
  });
});

describe("words", () => {
  it("turns the gateway's outcome names into plain words", () => {
    expect(humanReason("upstream_stalled")).toBe("went quiet mid-answer");
    expect(humanReason("something_new")).toBe("something new");
  });

  it("explains refusals, with the wait for a 429", () => {
    expect(explainRefusal(429, "this key may send 60 requests a minute", "12")).toBe("Too many requests: this key may send 60 requests a minute. Try again in 12 s.");
    expect(explainRefusal(401, "missing key", null)).toContain("Add one under Key");
    expect(explainRefusal(402, "tenant demo is over budget", null)).toContain("midnight UTC");
  });

  // The messages below are the gateway's own, copied from a run against the local stack with keys on.
  it("tells a missing key from a refused one", () => {
    expect(explainRefusal(401, "send a tenant key: Authorization: Bearer flm_live_…", null, "missing_api_key")).toBe(
      "This gateway asks for a tenant key. Paste one into Key, under More options.",
    );
    expect(explainRefusal(401, "invalid, revoked or expired API key", null, "invalid_api_key")).toBe(
      "The gateway didn't accept this key: it's wrong, revoked or expired. Check Key, or make a new one with npm run keys -- create.",
    );
  });

  it("says once, in local time, when a spent budget resets, and drops the per-target list", () => {
    const message =
      "the budget for feature demo/summarise is used up; it resets at 2026-12-24T00:00:00.000Z: fake/primary skipped (over budget); fake/backup skipped (over budget); fake/last-resort skipped (over budget)";
    const text = explainRefusal(402, message, null, "budget_exhausted");
    expect(text).toBe(
      `Over budget: feature demo/summarise has used its daily cap. It resets ${resetTime("2026-12-24T00:00:00.000Z")}. A smaller Max tokens may still fit: each request holds its largest possible cost.`,
    );
    expect(text).not.toContain("2026-12-24T");
    expect(text).not.toContain("skipped");
    expect(resetTime("2026-12-24T00:00:00.000Z")).toMatch(/^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/);
  });

  it("counts a rate limit of one in the singular", () => {
    expect(explainRefusal(429, "this key may send 1 requests a minute", "55", "rate_limited")).toBe("Too many requests: this key may send 1 request a minute. Try again in 55 s.");
    expect(explainRefusal(429, "this key may send 60 requests a minute", null, "rate_limited")).toBe("Too many requests: this key may send 60 requests a minute.");
  });

  it("names the field to change when a key and the form disagree", () => {
    expect(explainRefusal(403, 'this key belongs to tenant "default"; x-failoverlm-tenant can\'t change that', null, "tenant_mismatch")).toBe(
      "Not allowed: this key belongs to tenant default, and Tenant can't change that. Clear Tenant, or use a key made for that tenant.",
    );
    expect(explainRefusal(403, 'this key may not use route "relay"', null, "route_not_allowed")).toBe(
      "Not allowed: this key can't use route relay. Pick a route the key allows, or use another key.",
    );
    expect(explainRefusal(403, 'tenant "nobody" has no budget configured', null, "unknown_tenant")).toBe(
      "Not allowed: tenant nobody has no budget in the gateway's config. Use a tenant listed on Budgets.",
    );
  });

  it("says the gateway is down, not that no model could answer, when the console can't reach it", () => {
    expect(explainRefusal(502, "connection refused (is it running?)", null, "gateway_unreachable")).toBe(
      "The console couldn't reach the gateway: connection refused (is it running?). Send again once it's up.",
    );
  });

  it("falls back to the gateway's words when a coded message has a shape it doesn't know", () => {
    expect(explainRefusal(402, "budget gone", null, "budget_exhausted")).toBe("Over budget: budget gone. Budgets reset at midnight UTC.");
    expect(explainRefusal(429, "slow down", "3", "rate_limited")).toBe("Too many requests: slow down. Try again in 3 s.");
    expect(explainRefusal(403, "no", null, "some_new_code")).toBe("Not allowed: no");
  });
});
