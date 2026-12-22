# The Gemini example on its new model (2026-12-22)

On release day the Gemini example config switched from `gemini-flash-latest`, which answered none of 14 calls on
21 Dec ([record](2026-12-21-fresh-clone.md)), to `gemini-flash-lite-latest` (Harshan's call). This checks the
shipped example itself against Google.

## What was run

- **Config:** `config/failoverlm.gemini.example.json` as shipped, with only `server.port` moved to 8099 so it
  didn't clash with anything on 8080. Its one route, `gemini-free`: Gemini first (60 s for the first token), local
  mistral behind it, 120 s for the route.
- **Code:** `main` at 8b077c9 with the switch, on the release-day branch.
- **Key:** the AI Studio free tier, from `.env`.
- **Request:** one non-streamed chat at 06:20 UTC, a one-sentence question, `max_tokens` 80.

## Result

| What | Result |
|---|---|
| Status | **200**, in 4.5 s |
| Model that answered | **`gemini-flash-lite-latest`**, finish reason `stop`, no failover |
| Usage | 15 input and 22 output tokens, exact (not estimated) |

## Not covered

One request on one day; the free tier's speed and availability change. Ollama wasn't running, so the fallback
to mistral wasn't exercised here (it was on 21 Dec, in the same record as above).
