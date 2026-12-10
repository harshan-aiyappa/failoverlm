/**
 * Walkthrough: sends one streamed chat request through the gateway and prints
 * every SSE event as it arrives, with the time since the request went out.
 *
 *   node scripts/walkthrough/sse-watch.ts <route> [question] [--port 8096] [--max-tokens N]
 *
 * At the end: the answer as the client assembled it, and the longest pause between two pieces of text.
 */
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: "string", default: "8096" }, "max-tokens": { type: "string" } },
});
const [route = "prefill", question = "How do I reset my password in the app? Answer in two short sentences."] = positionals;

const started = performance.now();
const at = (): string => `+${String(Math.round(performance.now() - started)).padStart(5)} ms`;
const response = await fetch(`http://127.0.0.1:${values.port}/v1/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: route,
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: "user", content: question }],
    ...(values["max-tokens"] !== undefined ? { max_tokens: Number(values["max-tokens"]) } : {}),
  }),
});
console.log(`${at()}  HTTP ${response.status}`);
if (response.body === null) process.exit(1);

let text = "";
let lastTextAt: number | undefined;
let longestPause = 0;
let buffer = "";
const decoder = new TextDecoder();
for await (const bytes of response.body) {
  buffer += decoder.decode(bytes, { stream: true });
  for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
    const event = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    if (event.startsWith(":")) {
      console.log(`${at()}  ${event}`);
      continue;
    }
    const data = event.replace(/^data: /, "");
    if (data === "[DONE]") {
      console.log(`${at()}  [DONE]`);
      continue;
    }
    const chunk = JSON.parse(data) as {
      choices: { delta: { content?: string }; finish_reason: string | null }[];
      failover?: unknown;
      error?: unknown;
      usage?: unknown;
    };
    const choice = chunk.choices[0];
    if (chunk.failover !== undefined) console.log(`${at()}  failover ${JSON.stringify(chunk.failover)}`);
    else if (chunk.error !== undefined) console.log(`${at()}  error ${JSON.stringify(chunk.error)}`);
    else if (chunk.usage !== undefined) console.log(`${at()}  usage ${JSON.stringify(chunk.usage)}`);
    else if (choice?.finish_reason) console.log(`${at()}  finish_reason ${choice.finish_reason}`);
    else if (choice?.delta.content !== undefined) {
      const now = performance.now();
      if (lastTextAt !== undefined) longestPause = Math.max(longestPause, now - lastTextAt);
      lastTextAt = now;
      text += choice.delta.content;
      console.log(`${at()}  text ${JSON.stringify(choice.delta.content)}`);
    }
  }
}
console.log(`\nThe client's answer: ${JSON.stringify(text)}`);
console.log(`Longest pause between two pieces of text: ${Math.round(longestPause)} ms`);
