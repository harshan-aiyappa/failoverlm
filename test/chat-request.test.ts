import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseChatRequest } from "../src/api/chat-request.ts";

const user = [{ role: "user", content: "hi" }];

describe("chat request", () => {
  it("accepts the OpenAI shape with the parameters v1 forwards", () => {
    const body = {
      model: "default",
      messages: [{ role: "system", content: "Be brief." }, ...user],
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 200,
      stop: ["\n\n"],
      seed: 7,
    };
    assert.deepEqual(parseChatRequest(body), { ok: true, request: body });
  });

  it("names a parameter it doesn't support instead of dropping it", () => {
    assert.deepEqual(parseChatRequest({ model: "default", messages: user, tools: [] }), {
      ok: false,
      message: 'unsupported parameter "tools"',
      param: "tools",
    });
    assert.deepEqual(parseChatRequest({ model: "default", messages: [{ role: "user", content: "hi", name: "x" }] }), {
      ok: false,
      message: 'unsupported parameter "messages.0.name"',
      param: "messages.0.name",
    });
  });

  it("explains that v1 takes text messages only", () => {
    const result = parseChatRequest({ model: "default", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
    assert.deepEqual(result, { ok: false, message: "messages.0.content must be a string (v1 accepts text messages only)", param: "messages.0.content" });
  });

  it("rejects bad values with the field's path", () => {
    const cases: [unknown, RegExp][] = [
      [{ messages: user }, /^model:/],
      [{ model: "", messages: user }, /^model:/],
      [{ model: "default", messages: [] }, /^messages:/],
      [{ model: "default", messages: [{ role: "tool", content: "x" }] }, /^messages\.0\.role:/],
      [{ model: "default", messages: user, temperature: 3 }, /^temperature:/],
      [{ model: "default", messages: user, max_tokens: 0 }, /^max_tokens:/],
      [{ model: "default", messages: user, stream: "yes" }, /^stream:/],
      [[], /expected object/],
    ];
    for (const [body, pattern] of cases) {
      const result = parseChatRequest(body);
      assert.equal(result.ok, false, JSON.stringify(body));
      if (!result.ok) assert.match(result.message, pattern, JSON.stringify(body));
    }
  });
});
