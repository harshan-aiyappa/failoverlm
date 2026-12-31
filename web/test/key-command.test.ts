import { describe, expect, it } from "vitest";
import { createKeyCommand, createKeySchema, keyStatus, listKeysCommand, revokeKeyCommand, revokeTargetSchema, shellQuote } from "@/lib/key-command";

const NOW = new Date("2026-12-22T10:00:00Z");
const schema = createKeySchema(["relay", "relay-instruction"], NOW);
const empty = { tenant: "", routes: [], rate: "", label: "", expires: "" };

describe("shellQuote", () => {
  it("leaves plain words bare and single-quotes the rest", () => {
    expect(shellQuote("acme")).toBe("acme");
    expect(shellQuote("relay,relay-instruction")).toBe("relay,relay-instruction");
    expect(shellQuote("support app")).toBe("'support app'");
  });

  it("can't be broken out of", () => {
    expect(shellQuote("x'; rm -rf ~; echo '")).toBe(`'x'\\''; rm -rf ~; echo '\\'''`);
    expect(shellQuote("$(whoami) `id`")).toBe("'$(whoami) `id`'");
  });
});

describe("createKeySchema", () => {
  it("needs a tenant name the gateway accepts", () => {
    expect(schema.safeParse({ ...empty, tenant: "Acme" }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme" }).success).toBe(true);
  });

  it("checks routes, rate, label and expiry", () => {
    expect(schema.safeParse({ ...empty, tenant: "acme", routes: ["nope"] }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme", rate: "0" }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme", rate: "1.5" }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme", label: "line\nbreak" }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme", expires: "2026-12-22" }).success).toBe(false);
    expect(schema.safeParse({ ...empty, tenant: "acme", expires: "2027-03-31" }).success).toBe(true);
  });
});

describe("commands", () => {
  it("builds create with only the flags that are set", () => {
    expect(createKeyCommand({ ...empty, tenant: "acme" })).toBe("npm run keys -- create --tenant acme");
    expect(createKeyCommand({ tenant: "acme", routes: ["relay"], rate: "60", label: "support app", expires: "2027-03-31" })).toBe(
      "npm run keys -- create --tenant acme --routes relay --rate 60 --label 'support app' --expires 2027-03-31",
    );
  });

  it("revokes by prefix or id, nothing else", () => {
    expect(revokeTargetSchema.safeParse("flm_live_AbC12xYz").success).toBe(true);
    expect(revokeTargetSchema.safeParse("3f1c2b9e-1d2a-4c3b-9a8f-0e1d2c3b4a59").success).toBe(true);
    expect(revokeTargetSchema.safeParse("flm_live_short").success).toBe(false);
    expect(revokeTargetSchema.safeParse("flm_live_AbC12xYz; rm").success).toBe(false);
    expect(revokeKeyCommand("flm_live_AbC12xYz")).toBe("npm run keys -- revoke flm_live_AbC12xYz");
    expect(listKeysCommand("acme")).toBe("npm run keys -- list --tenant acme");
  });

  it("tells active, revoked and expired keys apart", () => {
    const now = NOW.getTime();
    expect(keyStatus({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(keyStatus({ revokedAt: "2026-12-01T00:00:00Z", expiresAt: null }, now)).toBe("revoked");
    expect(keyStatus({ revokedAt: null, expiresAt: "2026-12-21T00:00:00Z" }, now)).toBe("expired");
  });
});
