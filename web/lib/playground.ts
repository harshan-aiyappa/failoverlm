/**
 * The playground's run logic, kept apart from the page so it can be tested: how each stream event
 * changes a run, and what to tell the person when the gateway says no.
 */
import type { StreamEvent } from "./sse";
import type { PlaygroundEvent, PlaygroundRun } from "./store";

export function newRun(id: string, route: string, prompt: string, startedAt: number): PlaygroundRun {
  return {
    id,
    route,
    prompt,
    startedAt,
    status: "streaming",
    requestId: null,
    text: "",
    segments: [],
    pendingHandover: null,
    events: [{ at: 0, kind: "sent", label: `Sent to ${route}` }],
    usage: null,
    httpStatus: null,
    error: null,
  };
}

const push = (run: PlaygroundRun, event: PlaygroundEvent): PlaygroundRun => ({ ...run, events: [...run.events, event] });

/** One stream event applied to a run. `at` is milliseconds since the request was sent. */
export function applyEvent(run: PlaygroundRun, event: StreamEvent, at: number): PlaygroundRun {
  switch (event.type) {
    case "text": {
      let next = run;
      if (run.text === "") next = push(next, { at, kind: "first-token", label: `First words from ${event.model}` });
      const last = next.segments.at(-1);
      if (last === undefined || last.model !== event.model) {
        const segment = { model: event.model, from: next.text.length, ...(next.pendingHandover ? { handover: next.pendingHandover } : {}) };
        next = { ...next, segments: [...next.segments, segment], pendingHandover: null };
      }
      return { ...next, text: next.text + event.text };
    }
    case "failover": {
      const f = event.failover;
      return push(
        { ...run, pendingHandover: f },
        { at, kind: "failover", label: `${f.from} → ${f.to}`, detail: `${humanReason(f.reason)}; carried on by ${f.method}, after ${f.seenChars.toLocaleString("en")} characters` },
      );
    }
    case "usage":
      return { ...run, usage: { input: event.input, output: event.output, estimated: event.estimated } };
    case "error":
      return push({ ...run, status: "failed", error: event.message }, { at, kind: "error", label: "The stream ended with an error", detail: event.code ? `${event.code}: ${event.message}` : event.message });
    case "finish":
    case "done":
      return run;
  }
}

/** Closes a run that ended without an error event. */
export function finishRun(run: PlaygroundRun, at: number): PlaygroundRun {
  if (run.status !== "streaming") return run;
  return push({ ...run, status: "done" }, { at, kind: "finished", label: "Answer complete" });
}

export function stopRun(run: PlaygroundRun, at: number): PlaygroundRun {
  if (run.status !== "streaming") return run;
  return push({ ...run, status: "stopped" }, { at, kind: "stopped", label: "Stopped here" });
}

export function failRun(run: PlaygroundRun, at: number, message: string, httpStatus: number | null): PlaygroundRun {
  return push({ ...run, status: "failed", error: message, httpStatus }, { at, kind: "error", label: httpStatus === null ? "Didn't reach the gateway" : `The gateway said ${httpStatus}`, detail: message });
}

/** The gateway's attempt outcomes (src/chat-handler.ts Outcome) in plain words. */
const REASONS: Record<string, string> = {
  first_token_timeout: "no first words in time",
  upstream_stalled: "went quiet mid-answer",
  upstream_error_event: "sent an error mid-answer",
  upstream_ended_early: "ended the stream early",
  upstream_connection_lost: "the connection dropped",
  deadline_exceeded: "ran out of time",
  upstream_unreachable: "couldn't be reached",
  upstream_rate_limited: "rate-limited the request",
  upstream_rejected_request: "rejected the request",
  upstream_status: "answered with an error status",
  upstream_empty_answer: "gave an empty answer",
  upstream_refused: "refused",
};
export function humanReason(reason: string): string {
  return REASONS[reason] ?? reason.replaceAll("_", " ");
}

/** What a non-200 answer means for the person at the keyboard, in one line. */
export function explainRefusal(status: number, message: string, retryAfter: string | null): string {
  switch (status) {
    case 400:
      return `The request wasn't accepted: ${message}`;
    case 401:
      return `The gateway wants a tenant key (${message}). Add one under Key.`;
    case 402:
      return `Over budget: ${message}. Budgets reset at midnight UTC.`;
    case 403:
      return `Not allowed: ${message}`;
    case 404:
      return `Not found: ${message}`;
    case 429:
      return `Too many requests: ${message}.${retryAfter ? ` Try again in ${retryAfter} s.` : ""}`;
    case 502:
    case 503:
    case 504:
      return `No model could answer: ${message}`;
    default:
      return `${status}: ${message}`;
  }
}
