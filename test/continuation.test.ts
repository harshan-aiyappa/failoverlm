import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRequest } from "../src/api/chat-request.ts";
import type { ContinuationMethod, ResolvedTarget } from "../src/config.ts";
import { CONTINUE_INSTRUCTION, continuationCandidates, continuationRequest, targetKey } from "../src/routing/continuation.ts";
import { createHoldBack } from "../src/stream/hold-back.ts";
import { createSseEncoder } from "../src/stream/sse-encoder.ts";

const target = (model: string, continuation: ContinuationMethod): ResolvedTarget => ({
  providerName: "p",
  provider: { baseUrl: "http://localhost:1/v1", dialect: "openai", firstTokenTimeoutMs: 1_000, tokenGapTimeoutMs: 1_000 },
  model,
  continuation,
});

describe("hold-back: the unfinished word waits", () => {
  it("sends text up to the last whitespace and holds the rest", () => {
    const hold = createHoldBack();
    assert.equal(hold.push("The"), "");
    assert.equal(hold.push(" quick"), "The");
    assert.equal(hold.push(" bro"), " quick");
    assert.equal(hold.held(), " bro");
    assert.equal(hold.push("wn fox"), " brown");
    assert.equal(hold.flush(), " fox");
    assert.equal(hold.held(), "");
  });

  it("joined back together, the pieces are exactly the text", () => {
    const hold = createHoldBack();
    const pieces = ["Hello", ",", " world", ".\n\n", "1.", " First", " item", "\n"];
    const out = pieces.map((piece) => hold.push(piece)).join("") + hold.flush();
    assert.equal(out, pieces.join(""));
  });

  it("never ends what it sends in whitespace, so a failover lands on a word", () => {
    const hold = createHoldBack();
    for (const piece of ["It", " monitors", " the", " API", "'s", " health", ".", "\n\n", "Next"]) {
      const out = hold.push(piece);
      assert.ok(out === "" || !/\s$/.test(out), JSON.stringify(out));
    }
  });

  it("lets text without spaces through past the limit (Chinese, Japanese, Thai)", () => {
    const hold = createHoldBack(8);
    assert.equal(hold.push("断路器保护服务"), "");
    assert.equal(hold.push("免受故障"), "断路器保护服务免受故障");
  });
});

describe("continuation: who carries on", () => {
  const a = target("a", "instruction");
  const b = target("b", "prefill");
  const c = target("c", "none");
  const d = target("d", "prefill");

  it("prefill targets first, then instruction, in route order; never 'none' or a target that failed", () => {
    assert.deepEqual(
      continuationCandidates([a, b, c, d], new Set()).map((t) => t.model),
      ["b", "d", "a"],
    );
    assert.deepEqual(
      continuationCandidates([a, b, c, d], new Set([targetKey(b)])).map((t) => t.model),
      ["d", "a"],
    );
  });
});

describe("continuation: what they're sent", () => {
  const request: ChatRequest = { model: "route", messages: [{ role: "user", content: "Explain circuit breakers." }], max_tokens: 100, temperature: 0 };

  it("prefill: the answer so far is the start of the target's own reply", () => {
    const sent = continuationRequest(request, "It monitors the", target("b", "prefill"));
    assert.deepEqual(sent?.messages, [
      { role: "user", content: "Explain circuit breakers." },
      { role: "assistant", content: "It monitors the" },
    ]);
    assert.equal(sent?.temperature, 0, "sampling parameters carry over");
  });

  it("instruction: the answer so far, then a user message asking to continue it", () => {
    const sent = continuationRequest(request, "It monitors the", target("a", "instruction"));
    assert.deepEqual(sent?.messages.slice(1), [
      { role: "assistant", content: "It monitors the" },
      { role: "user", content: CONTINUE_INSTRUCTION },
    ]);
  });

  it("max_tokens shrinks by the tokens already in the answer; none left means nothing to send", () => {
    assert.equal(continuationRequest(request, "It monitors the", target("b", "prefill"))?.max_tokens, 100 - 4);
    assert.equal(continuationRequest({ ...request, max_tokens: 3 }, "It monitors the", target("b", "prefill")), undefined);
    assert.equal(continuationRequest({ ...request, max_tokens: undefined }, "It monitors the", target("b", "prefill"))?.max_tokens, undefined);
  });

  it("nothing seen yet: the original request, a restart nobody saw", () => {
    assert.equal(continuationRequest(request, "", target("c", "none")), request);
  });

  it("extends a caller's own prefill instead of adding a second assistant message", () => {
    const prefilled: ChatRequest = { ...request, messages: [...request.messages, { role: "assistant", content: "Answer: " }] };
    const sent = continuationRequest(prefilled, "It monitors", target("b", "prefill"));
    assert.deepEqual(sent?.messages.at(-1), { role: "assistant", content: "Answer: It monitors" });
    assert.equal(sent?.messages.length, 2);
  });

  it("refuses to build a continuation for a target that doesn't continue", () => {
    assert.throws(() => continuationRequest(request, "It monitors the", target("c", "none")), /does not continue/);
  });
});

describe("encoder: failover and keep-alive", () => {
  it("announces a failover in a chunk with an empty delta; later chunks name the new model", () => {
    const encoder = createSseEncoder({ id: "chatcmpl-1", model: "primary", created: 1 });
    const parse = (sse: string) => JSON.parse(sse.slice("data: ".length)) as Record<string, unknown>;
    assert.equal(parse(encoder.delta("The quick")).model, "primary");
    const info = { from: "p/primary", to: "p/backup", method: "prefill", reason: "upstream_stalled", seenChars: 9 } as const;
    const chunk = parse(encoder.failover(info, "backup"));
    assert.deepEqual(chunk.failover, info);
    assert.deepEqual(chunk.choices, [{ index: 0, delta: {}, finish_reason: null }]);
    assert.equal(chunk.model, "backup");
    assert.equal(parse(encoder.delta(" brown")).model, "backup");
    assert.equal(encoder.keepAlive(), ": keep-alive\n\n");
  });
});
