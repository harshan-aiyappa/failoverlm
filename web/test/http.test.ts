// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readJson, sameOrigin } from "@/lib/server/http";

const req = (headers: Record<string, string>, body = "{}") => new Request("http://127.0.0.1:51300/api/playground", { method: "POST", headers, body });

describe("sameOrigin", () => {
  it("accepts the console's own pages", () => {
    expect(sameOrigin(req({ origin: "http://127.0.0.1:51300", host: "127.0.0.1:51300" }))).toBe(true);
    expect(sameOrigin(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
  });

  it("refuses another site", () => {
    expect(sameOrigin(req({ origin: "https://evil.example", host: "127.0.0.1:51300" }))).toBe(false);
    expect(sameOrigin(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(sameOrigin(req({ origin: "null", host: "127.0.0.1:51300" }))).toBe(false);
  });
});

describe("readJson", () => {
  it("refuses bodies over the limit and bad JSON", async () => {
    await expect(readJson(req({}, "x".repeat(100)), 10)).rejects.toMatchObject({ status: 413 });
    await expect(readJson(req({}, "{nope"), 100)).rejects.toMatchObject({ status: 400 });
    await expect(readJson(req({}, '{"a":1}'), 100)).resolves.toEqual({ a: 1 });
  });
});
