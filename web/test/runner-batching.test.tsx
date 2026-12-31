import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRunner } from "@/app/(console)/playground/use-runner";
import { frameBatcher } from "@/lib/frame-batch";
import { useConsoleStore } from "@/lib/store";

const token = (text: string) =>
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "primary", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`;

function streamOf(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

beforeEach(() => useConsoleStore.setState({ runs: [] }));
afterEach(() => vi.unstubAllGlobals());

it("hands a frame's items over once, and flush hands over the rest at once", () => {
  const frames: (() => void)[] = [];
  const apply = vi.fn();
  const batch = frameBatcher<number>(apply, (callback) => frames.push(callback), () => {});
  for (const n of [1, 2, 3]) batch.push(n);
  expect(apply).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
  frames[0]?.();
  expect(apply).toHaveBeenCalledWith([1, 2, 3]);
  batch.push(4);
  batch.flush();
  expect(apply).toHaveBeenLastCalledWith([4]);
  batch.flush();
  expect(apply).toHaveBeenCalledTimes(2);
});

// a11y-19: each streamed token used to be its own store update, so the answer re-rendered per token.
it("applies a burst of tokens as one update, and keeps all of the text", async () => {
  const words = Array.from({ length: 40 }, (_, i) => `w${i} `);
  vi.stubGlobal("fetch", async () => new Response(streamOf([words.map(token).join("")]), { status: 200, headers: { "x-request-id": "req-1" } }));
  let updates = 0;
  const unsubscribe = useConsoleStore.subscribe(() => updates++);
  const { result } = renderHook(() => useRunner());
  await act(async () => {
    await result.current.send({ route: "relay", prompt: "hi", system: "", maxTokens: 64, tenant: "", feature: "", key: "" });
  });
  await waitFor(() => expect(useConsoleStore.getState().runs[0]?.status).toBe("done"));
  unsubscribe();
  expect(useConsoleStore.getState().runs[0]?.text).toBe(words.join(""));
  // start, request id, at most a couple of token batches, finish: nowhere near one per token.
  expect(updates).toBeLessThan(8);
});
