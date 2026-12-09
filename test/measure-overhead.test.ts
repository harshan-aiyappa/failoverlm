import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { measureOverhead, percentile, timeStream } from "../scripts/overhead/measure.ts";
import type { Sample } from "../scripts/overhead/measure.ts";
import { startFakeProvider } from "../src/testing/fake-provider.ts";
import type { FakeProvider } from "../src/testing/fake-provider.ts";

describe("overhead harness", () => {
  it("takes nearest-rank percentiles", () => {
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    assert.equal(percentile(hundred, 50), 50);
    assert.equal(percentile(hundred, 95), 95);
    assert.equal(percentile([3, 1, 2], 50), 2);
    assert.equal(percentile([7], 95), 7);
    assert.throws(() => percentile([], 50), RangeError);
    assert.throws(() => percentile([1], 0), RangeError);
  });

  it("alternates which side goes first, skips the warm-up, and reports per-pair differences", async () => {
    const order: string[] = [];
    const sampler = (name: string, sample: Sample) => async () => {
      order.push(name);
      return sample;
    };
    const report = await measureOverhead({
      baseline: sampler("b", { ttftMs: 10, totalMs: 20 }),
      candidate: sampler("c", { ttftMs: 13, totalMs: 26 }),
      pairs: 4,
      warmup: 1,
    });
    assert.deepEqual(order, ["b", "c", "b", "c", "c", "b", "b", "c", "c", "b"]);
    assert.equal(report.pairs, 4);
    assert.deepEqual(report.added, { ttft: { p50: 3, p95: 3 }, total: { p50: 6, p95: 6 } });
  });

  it("runs that many pairs at once under load, and still reports every pair", async () => {
    let inFlight = 0;
    let most = 0;
    const sampler = (sample: Sample) => async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return sample;
    };
    const report = await measureOverhead({
      baseline: sampler({ ttftMs: 10, totalMs: 20 }),
      candidate: sampler({ ttftMs: 12, totalMs: 21 }),
      pairs: 9,
      warmup: 2,
      concurrency: 3,
    });
    assert.equal(most, 3);
    assert.deepEqual([report.pairs, report.concurrency], [9, 3]);
    assert.deepEqual(report.added, { ttft: { p50: 2, p95: 2 }, total: { p50: 1, p95: 1 } });
    await assert.rejects(measureOverhead({ baseline: sampler({ ttftMs: 1, totalMs: 1 }), candidate: sampler({ ttftMs: 1, totalMs: 1 }), pairs: 1, concurrency: 0 }), RangeError);
  });

  describe("against the fake provider", () => {
    let fake: FakeProvider;
    before(async () => {
      fake = await startFakeProvider();
    });
    after(() => fake.close());
    const body = { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] };

    it("times the first answer text and the end of the stream", async () => {
      fake.script("m", { firstTokenDelayMs: 60, tokenDelayMs: 10 });
      const sample = await timeStream(`${fake.baseUrl}/chat/completions`, body);
      assert.ok(sample.ttftMs >= 55, `first token after ${sample.ttftMs.toFixed(1)} ms`);
      assert.ok(sample.totalMs >= sample.ttftMs + 80, `whole answer after ${sample.totalMs.toFixed(1)} ms`);
    });

    it("counts keep-alives as waiting, not as the first token", async () => {
      fake.script("m", { firstTokenDelayMs: 80, keepAliveEveryMs: 20 });
      const sample = await timeStream(`${fake.baseUrl}/chat/completions`, body);
      assert.ok(sample.ttftMs >= 75, `first token after ${sample.ttftMs.toFixed(1)} ms`);
    });

    it("fails on an error status instead of timing it", async () => {
      fake.script("m", { status: 503 });
      await assert.rejects(timeStream(`${fake.baseUrl}/chat/completions`, body), /HTTP 503/);
    });
  });
});
