import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateInputTokens, estimateTokens, settleUsage } from "../src/usage.ts";

/** mistral 7B's real counts for these texts, measured through Ollama on 8 Dec 2026 (template tokens removed). */
const MEASURED: [string, number, string][] = [
  ["English", 18, "Hello! My order arrived damaged and I would like a replacement or a refund, please."],
  ["Hindi", 87, "नमस्ते! मेरा ऑर्डर टूटा हुआ आया है और मुझे इसका बदला या पैसे वापस चाहिए, कृपया।"],
  ["Kannada", 99, "ನಮಸ್ಕಾರ! ನನ್ನ ಆರ್ಡರ್ ಹಾಳಾಗಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಬದಲಿ ಅಥವಾ ಹಣ ವಾಪಸ್ ಕೊಡಿ."],
  ["Code", 35, "def retry(fn, attempts=3):\n    for i in range(attempts):\n        try: return fn()\n        except TimeoutError: pass"],
];

describe("usage", () => {
  it("uses the provider's numbers when it reports them", () => {
    assert.deepEqual(settleUsage({ inputTokens: 10, outputTokens: 4 }, [{ content: "hi" }], "Hello"), {
      inputTokens: 10,
      outputTokens: 4,
      estimated: false,
    });
  });

  it("estimates, and says so, when the provider reports nothing", () => {
    assert.deepEqual(settleUsage(undefined, [{ content: "abcdefgh" }], "abcd"), { inputTokens: 6, outputTokens: 1, estimated: true });
    assert.equal(estimateInputTokens([{ content: "" }, { content: "" }]), 8, "4 template tokens per message");
  });

  it("stays within 20% of the measured counts in English, Hindi, Kannada and code", () => {
    for (const [name, real, text] of MEASURED) {
      const error = (estimateTokens(text) - real) / real;
      assert.ok(Math.abs(error) <= 0.2, `${name}: estimate ${estimateTokens(text)} vs ${real} (${Math.round(error * 100)}%)`);
    }
  });

  it("would undercount Indian languages badly with characters / 4 (why the estimate is script-aware)", () => {
    for (const [name, real, text] of MEASURED.filter(([name]) => name === "Hindi" || name === "Kannada")) {
      assert.ok(Math.ceil(text.length / 4) < real * 0.3, name);
    }
  });
});
