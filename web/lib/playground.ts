/**
 * The playground's run logic, kept apart from the page so it can be tested: how each stream event
 * changes a run, and what to tell the person when the gateway says no.
 */
import { METHOD } from "./labels";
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
    tier: null,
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
        { at, kind: "failover", label: `Failover: ${f.from} → ${f.to}`, detail: `${humanReason(f.reason)}; the next model ${METHOD[f.method]?.did ?? `carried on (${f.method})`}, after ${f.seenChars.toLocaleString("en")} characters` },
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

const resetStamp = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "24 Dec, 05:30", in the machine's time zone, with the punctuation fixed for the same reason as timestamp(). */
export function resetTime(iso: string): string {
  const part = Object.fromEntries(resetStamp.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${part.day} ${part.month}, ${part.hour}:${part.minute}`;
}

/**
 * What a non-200 answer means for the person at the keyboard, in one line. The gateway's error code says
 * which refusal it is, so the words can name the field to change; the gateway's own message is the
 * fallback when the code is missing or new, and the text the sentences are built from.
 */
export function explainRefusal(status: number, message: string, retryAfter: string | null, code?: string): string {
  switch (code) {
    case "gateway_unreachable":
      return `The console couldn't reach the gateway: ${message}. Send again once it's up.`;
    case "missing_api_key":
      return "This gateway asks for a tenant key. Paste one into the Key field.";
    case "invalid_api_key":
      return "The gateway didn't accept this key: it's wrong, revoked or expired. Check Key, or make a new one with npm run keys -- create.";
    case "budget_exhausted": {
      // "the budget for feature demo/summarise is used up; it resets at <ISO>: <one skip per target>"
      const [, scope, name, resetsAt] = /^the budget for (tenant|feature) (\S+) is used up; it resets at (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/.exec(message) ?? [];
      if (scope && name && resetsAt && !Number.isNaN(Date.parse(resetsAt))) {
        return `Over budget: ${scope} ${name} has used its daily cap. It resets ${resetTime(resetsAt)}. A smaller Max tokens may still fit: each request holds its largest possible cost.`;
      }
      break;
    }
    case "rate_limited": {
      const perMinute = /may send (\d+) requests? a minute/.exec(message)?.[1];
      if (perMinute !== undefined) {
        const wait = retryAfter ? ` Try again in ${retryAfter} s.` : "";
        return `Too many requests: this key may send ${perMinute} ${perMinute === "1" ? "request" : "requests"} a minute.${wait}`;
      }
      break;
    }
    case "tenant_mismatch": {
      const owner = /tenant "([^"]+)"/.exec(message)?.[1];
      if (owner !== undefined) return `Not allowed: this key belongs to tenant ${owner}, and Tenant can't change that. Clear Tenant, or use a key made for that tenant.`;
      break;
    }
    case "route_not_allowed": {
      const route = /route "([^"]*)"/.exec(message)?.[1];
      if (route !== undefined) return `Not allowed: this key can't use route ${route}. Pick a route the key allows, or use another key.`;
      break;
    }
    case "unknown_tenant": {
      const tenant = /tenant "([^"]+)"/.exec(message)?.[1];
      if (tenant !== undefined) return `Not allowed: tenant ${tenant} has no budget in the gateway's config. Use a tenant listed on Budgets.`;
      break;
    }
  }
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
