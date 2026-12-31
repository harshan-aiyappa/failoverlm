# Guide: try it, use it, test it

Three things you may want to do, easiest first. You need Node 24.

## 1. Try it in the console

No API key and no Docker. Start it with the commands in [the README](../README.md#try-it-no-api-key-no-docker), then open
http://127.0.0.1:51300/playground.

1. Under **Break the next answer**, choose how it breaks, then press **Break it**.
2. Press **Send**.
3. Watch the answer. A purple tag marks the word where the next model took over, and **What happened** shows when.

| How it breaks | What it copies from real life |
|---|---|
| Drop the connection | The provider's connection dies |
| Go quiet (stall) | The model stops sending, but the connection stays open |
| Send an error event | The provider reports an error part way through |
| End the stream early | The stream stops without saying it finished |

The other pages show the gateway's routes, providers, spend and limits. Charts need the metrics container; without it they
say "not connected". A page the gateway has no data for yet says that too.

## 2. Send it a request

The same test stack answers over HTTP. `model` is a **route** name, not a provider's model name:

```bash
curl -N http://127.0.0.1:51301/v1/chat/completions -H 'content-type: application/json' -d '{
  "model": "relay", "stream": true,
  "messages": [{ "role": "user", "content": "What does a gateway do?" }] }'
```

Leave out `"stream": true` to get one JSON reply.

## 3. Use it with real models

1. Install [Ollama](https://ollama.com), then `ollama pull mistral` and `ollama pull llama3`.
2. Copy `config/failoverlm.example.json` to `config/local.json` and delete the `hosted-free` route, which needs a key.
3. Start it: `npm run gateway -- --config config/local.json`.
4. Send the request above to port **8080**, with `"model": "default"`.

An app that already calls an OpenAI-style chat API changes its base URL to `http://127.0.0.1:8080/v1` and uses a route name
as the model. Only part of that API is supported: [which clients work](../README.md#development).

| To add | Start from |
|---|---|
| OpenRouter's free models | `config/failoverlm.example.json`, with `OPENROUTER_API_KEY` in `.env` |
| Gemini | `config/failoverlm.gemini.example.json`, with `GEMINI_API_KEY` in `.env` |
| Budgets and a cost record | `config/failoverlm.budgets.example.json`, after `docker compose up -d` |
| A key for each customer | `config/failoverlm.secure.example.json`, then `npm run keys -- create` |
| A fast and a strong model | `config/failoverlm.tiers.example.json` |

## 4. Run the tests

```bash
docker compose up -d                                   # the stores; without them, some tests are skipped
npm run check                                          # the gateway: types, lint, tests
cd web && npm run check                                # the console: types, lint, unit and component tests
npx playwright install chromium && npm run test:e2e -- --project=desktop --project=mobile   # the console in a browser
```

No test needs an API key.

## If something goes wrong

| You see | Do this |
|---|---|
| The gateway won't start and names an API key | A route in your config needs that key: set it in `.env`, or delete the route |
| "Port already in use" | Something else uses it. The test stack takes 51300 to 51303, the gateway 8080 |
| A reply that says the model isn't found | `model` must be a route name from your config |
| Charts say "not connected" | Start the metrics container: [`web/README.md`](../web/README.md) |

Before you rely on it, read the [limitations](limitations.md): it has no production users, and the console has no sign-in.
