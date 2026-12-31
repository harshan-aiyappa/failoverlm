/**
 * Reads the gateway's stream (OpenAI chat-completion chunks over server-sent events) into events
 * the playground can show: text, the model that produced it, a failover note, usage, an error.
 */
export interface FailoverNote {
  from: string;
  to: string;
  method: string;
  reason: string;
  seenChars: number;
}

export type StreamEvent =
  | { type: "text"; model: string; text: string }
  | { type: "failover"; model: string; failover: FailoverNote }
  | { type: "finish"; reason: string }
  | { type: "usage"; input: number; output: number; estimated: boolean }
  | { type: "error"; message: string; code: string | null }
  | { type: "done" };

interface Chunk {
  model?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
  failover?: Partial<FailoverNote>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; estimated?: unknown };
  error?: { message?: unknown; code?: unknown };
}

/** Turns one `data:` payload into zero or more events. Unknown fields are ignored, as OpenAI clients do. */
export function parseData(data: string): StreamEvent[] {
  if (data === "[DONE]") return [{ type: "done" }];
  let chunk: Chunk;
  try {
    chunk = JSON.parse(data) as Chunk;
  } catch {
    return [];
  }
  const events: StreamEvent[] = [];
  const model = typeof chunk.model === "string" ? chunk.model : "unknown";
  if (chunk.error !== undefined) {
    events.push({
      type: "error",
      message: typeof chunk.error.message === "string" ? chunk.error.message : "the stream ended with an error",
      code: typeof chunk.error.code === "string" ? chunk.error.code : null,
    });
  }
  if (chunk.failover !== undefined) {
    const f = chunk.failover;
    events.push({
      type: "failover",
      model,
      failover: {
        from: String(f.from ?? "?"),
        to: String(f.to ?? "?"),
        method: String(f.method ?? "?"),
        reason: String(f.reason ?? "?"),
        seenChars: typeof f.seenChars === "number" ? f.seenChars : 0,
      },
    });
  }
  for (const choice of chunk.choices ?? []) {
    if (typeof choice.delta?.content === "string" && choice.delta.content !== "") events.push({ type: "text", model, text: choice.delta.content });
    if (typeof choice.finish_reason === "string") events.push({ type: "finish", reason: choice.finish_reason });
  }
  if (chunk.usage !== undefined && typeof chunk.usage.prompt_tokens === "number" && typeof chunk.usage.completion_tokens === "number") {
    events.push({ type: "usage", input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens, estimated: chunk.usage.estimated === true });
  }
  return events;
}

/** Splits a growing SSE buffer into complete `data:` payloads and the unfinished rest. Comments (keep-alives) are dropped. */
export function splitEvents(buffer: string): { payloads: string[]; rest: string } {
  const normalised = buffer.replace(/\r\n/g, "\n");
  const blocks = normalised.split("\n\n");
  const rest = blocks.pop() ?? "";
  const payloads: string[] = [];
  for (const block of blocks) {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data !== "") payloads.push(data);
  }
  return { payloads, rest };
}

export async function* readStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { payloads, rest } = splitEvents(buffer);
    buffer = rest;
    for (const payload of payloads) yield* parseData(payload);
  }
  const { payloads } = splitEvents(`${buffer}${decoder.decode()}\n\n`);
  for (const payload of payloads) yield* parseData(payload);
}
