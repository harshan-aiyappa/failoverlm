/**
 * A response that is kept instead of sent: lets one handler call another (the
 * prompt runner calls the chat handler) and read what it would have sent.
 */
import type { ResponseSink } from "./server.ts";

export interface Captured {
  /** 0 if nothing was written (the client left before an answer). */
  status: number;
  headers: Record<string, string>;
  body: string;
}

export function captureResponse(): ResponseSink & { captured(): Captured } {
  let status = 0;
  const headers: Record<string, string> = {};
  let body = "";
  let ended = false;
  return {
    get headersSent() {
      return status !== 0;
    },
    get destroyed() {
      return ended;
    },
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    writeHead(code, more = {}) {
      status = code;
      for (const [name, value] of Object.entries(more)) headers[name.toLowerCase()] = value;
    },
    write(chunk) {
      body += chunk;
    },
    end(chunk) {
      if (chunk !== undefined) body += chunk;
      ended = true;
    },
    captured: () => ({ status, headers: { ...headers }, body }),
  };
}
