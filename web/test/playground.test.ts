import { describe, expect, it } from "vitest";
import { applyEvent, explainRefusal, failRun, finishRun, humanReason, newRun, stopRun } from "@/lib/playground";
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
});
