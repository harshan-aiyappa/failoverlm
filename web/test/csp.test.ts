import { describe, expect, it } from "vitest";
import { buildCsp, newNonce } from "@/lib/csp";

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

describe("buildCsp", () => {
  it("allows scripts only with the nonce: no inline scripts, no eval in production", () => {
    const csp = buildCsp("abc123", false);
    expect(directive(csp, "script-src")).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-eval");
    expect(directive(csp, "script-src")).not.toContain("unsafe-inline");
  });

  it("adds eval and the hot-reload socket in development only", () => {
    const csp = buildCsp("abc123", true);
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' ws: wss:");
  });

  it("keeps the page out of frames, plugins and foreign form posts", () => {
    const csp = buildCsp("n", false);
    for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "connect-src 'self'"]) {
      expect(csp.split("; ")).toContain(d);
    }
  });

  it("lists no nonce in style-src, which would switch its 'unsafe-inline' off", () => {
    expect(directive(buildCsp("n", false), "style-src")).toBe("style-src 'self' 'unsafe-inline'");
  });
});

describe("newNonce", () => {
  it("is 128 bits of base64, new each time", () => {
    const a = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(newNonce()).not.toBe(a);
  });
});
