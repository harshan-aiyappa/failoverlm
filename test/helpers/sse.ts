/**
 * Test-only helpers for reading SSE bodies.
 *
 * parseSse needs the whole body before it can split it, which is fine in a test
 * and wrong in the gateway: there, an event can be cut across two network reads
 * and the parser has to keep the leftover bytes until the rest arrives (slice S1).
 */

export interface SseEvent {
  /** The data lines joined with "\n", if the event had any. */
  data?: string;
  /** Comment lines (": ..."), used as keep-alives. */
  comments: string[];
}

export function parseSse(body: string): SseEvent[] {
  return body
    .split(/\r?\n\r?\n/)
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, ""));
      const comments = lines.filter((line) => line.startsWith(":")).map((line) => line.slice(1).trim());
      return data.length > 0 ? { data: data.join("\n"), comments } : { comments };
    });
}

/** The JSON chunks of a stream, without [DONE] and without comments. */
export function chunksOf(events: SseEvent[]): Record<string, unknown>[] {
  return events
    .flatMap((event) => (event.data === undefined || event.data === "[DONE]" ? [] : [event.data]))
    .map((data) => JSON.parse(data) as Record<string, unknown>);
}

/** Joins every delta.content in the stream. */
export function textOf(events: SseEvent[]): string {
  let text = "";
  for (const chunk of chunksOf(events)) {
    const choices = chunk.choices as { delta?: { content?: unknown } }[] | undefined;
    const content = choices?.[0]?.delta?.content;
    if (typeof content === "string") text += content;
  }
  return text;
}

export function contentChunkCount(events: SseEvent[]): number {
  return chunksOf(events).filter((chunk) => {
    const choices = chunk.choices as { delta?: { content?: unknown } }[] | undefined;
    const content = choices?.[0]?.delta?.content;
    return typeof content === "string" && content !== "";
  }).length;
}
