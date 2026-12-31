import "server-only";
import type { Envelope, Source } from "@/lib/contracts";

/** A JSON answer that is never cached: every number on screen is read when asked for. */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function ok<T>(source: Source, data: T, note?: string): Envelope<T> {
  return { state: "ok", source, fetchedAt: new Date().toISOString(), data, ...(note === undefined ? {} : { note }) };
}

/**
 * Refuses a state-changing request from another site. The console has no sign-in yet (gap
 * console-login), so a page elsewhere must not be able to make a visitor's browser send requests
 * through it: the Origin, when the browser sends one, must be this console's own.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") !== "cross-site";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const parsed = URL.parse(origin);
  return parsed !== null && host !== null && parsed.host === host;
}

/** Reads a request body as JSON, refusing anything larger than `limit` bytes. */
export async function readJson(request: Request, limit: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) throw new BodyError(413, `body is larger than ${limit} bytes`);
  const text = await request.text();
  if (Buffer.byteLength(text) > limit) throw new BodyError(413, `body is larger than ${limit} bytes`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError(400, "body is not valid JSON");
  }
}

export class BodyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** fetch with a deadline; never throws on HTTP status, only on network failure or timeout. */
export async function fetchWithin(url: string, init: RequestInit & { timeoutMs: number }): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  return fetch(url, { ...rest, cache: "no-store", signal: rest.signal ?? AbortSignal.timeout(timeoutMs) });
}
