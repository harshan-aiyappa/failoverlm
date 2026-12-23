// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as keys } from "@/app/api/keys/route";
import { GET as metrics } from "@/app/api/metrics/[view]/route";
import { POST as playground } from "@/app/api/playground/route";
import { GET as requests } from "@/app/api/requests/route";
import { POST as scenario } from "@/app/api/local-stack/scenario/route";

afterEach(() => vi.unstubAllEnvs());
const base = "http://127.0.0.1:51300";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: base, host: "127.0.0.1:51300", ...headers }, body: JSON.stringify(body) });
const message = { route: "relay", prompt: "hi", maxTokens: 16 };

describe("routes with no endpoint behind them", () => {
  it("say so instead of inventing data when fixtures are off", async () => {
    vi.stubEnv("FAILOVERLM_CONSOLE_FIXTURES", "0");
    expect(await (await requests(new Request(`${base}/api/requests`))).json()).toEqual({ state: "missing_endpoint", gap: "request-log" });
    expect(await (await keys()).json()).toEqual({ state: "missing_endpoint", gap: "key-admin" });
  });

  it("label fixtures as fixtures when they're on", async () => {
    vi.stubEnv("FAILOVERLM_CONSOLE_FIXTURES", "1");
    vi.stubEnv("FAILOVERLM_CONFIG_PATH", "");
    const body = await (await requests(new Request(`${base}/api/requests?pageSize=10`))).json();
    expect(body.source).toBe("fixture");
    expect(body.data.rows).toHaveLength(10);
  });
});

describe("metrics", () => {
  it("is not connected without Prometheus, and refuses unknown views", async () => {
    vi.stubEnv("FAILOVERLM_PROMETHEUS_URL", "");
    const res = await metrics(new Request(`${base}/api/metrics/overview`), { params: Promise.resolve({ view: "overview" }) });
    expect((await res.json()).state).toBe("not_connected");
    const bad = await metrics(new Request(`${base}/api/metrics/secrets`), { params: Promise.resolve({ view: "secrets" }) });
    expect(bad.status).toBe(404);
  });
});

describe("playground", () => {
  it("refuses another site, a bad body and a malformed key before calling the gateway", async () => {
    expect((await playground(post("/api/playground", message, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await playground(post("/api/playground", { ...message, maxTokens: 0 }))).status).toBe(400);
    const res = await playground(post("/api/playground", message, { authorization: "Bearer not-a-key" }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain("not-a-key");
  });

  it("answers 502 when the gateway isn't there", async () => {
    vi.stubEnv("FAILOVERLM_GATEWAY_URL", "http://127.0.0.1:9");
    const res = await playground(post("/api/playground", message));
    expect(res.status).toBe(502);
    // Its own code, so the playground says the gateway is down rather than that no model could answer.
    expect(await res.json()).toMatchObject({ error: { code: "gateway_unreachable", type: "console_error" } });
  });
});

describe("local stack scenario", () => {
  it("is refused when no local stack is connected", async () => {
    vi.stubEnv("FAILOVERLM_LOCAL_STACK_URL", "");
    const res = await scenario(post("/api/local-stack/scenario", { model: "primary", failMode: "stall", failAfterTokens: 5 }));
    expect(res.status).toBe(404);
  });
});
