/**
 * The parts of an OpenAI-compatible stream that FailoverLM relies on.
 *
 * The same rules run against recordings of real providers and against the fake.
 * If a real provider breaks a rule, the gateway's parser needs to change. If the
 * fake breaks one, the fake is lying and every test built on it is suspect.
 */
import type { SseEvent } from "./sse.ts";

/** Returns every broken rule. An empty list means the stream conforms. */
export function streamContractProblems(events: SseEvent[]): string[] {
  const problems: string[] = [];
  const data = events.flatMap((event) => (event.data === undefined ? [] : [event.data]));

  if (data.at(-1) !== "[DONE]") problems.push("the stream does not end with data: [DONE]");
  const done = data.indexOf("[DONE]");
  if (done !== -1 && done !== data.length - 1) problems.push("data: [DONE] appears before the end");

  let sawContent = false;
  let sawFinish = false;
  let finishReason: string | undefined;
  data.forEach((raw, index) => {
    if (raw === "[DONE]") return;
    const where = `chunk ${index}`;
    let chunk: unknown;
    try {
      chunk = JSON.parse(raw);
    } catch {
      problems.push(`${where}: data is not JSON`);
      return;
    }
    if (!isRecord(chunk)) {
      problems.push(`${where}: data is not a JSON object`);
      return;
    }
    if (typeof chunk.id !== "string") problems.push(`${where}: id is not a string`);
    if (chunk.object !== "chat.completion.chunk") problems.push(`${where}: object is not "chat.completion.chunk"`);
    if (typeof chunk.created !== "number") problems.push(`${where}: created is not a number`);
    if (typeof chunk.model !== "string") problems.push(`${where}: model is not a string`);
    if (!Array.isArray(chunk.choices)) {
      problems.push(`${where}: choices is not an array`);
      return;
    }

    if (chunk.choices.length === 0) {
      // Usage chunk: only after the finish, only when the client asked for it.
      if (!sawFinish) problems.push(`${where}: a chunk with no choices arrived before the finish`);
      const usage = chunk.usage;
      if (!isRecord(usage)) {
        problems.push(`${where}: a chunk with no choices has no usage`);
      } else {
        for (const field of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
          if (typeof usage[field] !== "number") problems.push(`${where}: usage.${field} is not a number`);
        }
      }
      return;
    }

    const choice: unknown = chunk.choices[0];
    if (!isRecord(choice)) {
      problems.push(`${where}: choices[0] is not an object`);
      return;
    }
    if (choice.index !== 0) problems.push(`${where}: choices[0].index is not 0`);
    if (!isRecord(choice.delta)) problems.push(`${where}: choices[0].delta is not an object`);
    if (choice.finish_reason !== null && typeof choice.finish_reason !== "string") {
      problems.push(`${where}: finish_reason is neither null nor a string`);
    }

    const delta = isRecord(choice.delta) ? choice.delta : {};
    if (typeof delta.content === "string" && delta.content !== "") {
      if (sawFinish) problems.push(`${where}: content arrived after the finish`);
      if (!sawContent && delta.role !== "assistant") problems.push(`${where}: the first content chunk has no role "assistant"`);
      sawContent = true;
    }
    if (typeof choice.finish_reason === "string") {
      // OpenRouter repeats the same finish_reason on its usage chunk (recorded 10 Dec 2026), and the
      // parser reads the last one, so only a second, different reason breaks the rule.
      if (finishReason !== undefined && choice.finish_reason !== finishReason) problems.push(`${where}: a second, different finish_reason`);
      finishReason = choice.finish_reason;
      sawFinish = true;
    }
  });

  if (!sawFinish) problems.push("no chunk carries a finish_reason");
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
