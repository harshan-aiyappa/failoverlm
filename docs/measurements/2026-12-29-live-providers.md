# Real providers through the gateway (2026-12-29)

A check that the release gateway still talks to the three real providers it was built against, and that its
fallback paths behave the same on real failures as on the fake: a rate limit, a bad key and an empty answer.
It also tests the "Fallbacks" number the v1.1 console shows.

## What was run

- **Code:** `feature/v1.1-web` at 4d6c00c. The gateway's `src/` there is the same as `main` (deb7141).
- **How:** `node --env-file=.env scripts/gateway.ts --config <throwaway config>` on 127.0.0.1:51340, so nothing
  clashed with a gateway on 8080. Stopped with SIGTERM afterwards.
- **Keys:** OpenRouter and AI Studio free tiers, from `.env`. The bad-key route reads a made-up key from its
  own variable.
- **Requests:** five streamed chats, one at a time, 05:41 to 05:45 UTC. Each was the same one-sentence question
  with `max_tokens` 80.
- **Apple M4, Node 24.14.1, Ollama 0.40.22** (mistral). Mistral had not been loaded before the first request.

The config (it names environment variables, never keys):

| Route | Targets, in order |
|---|---|
| `default` | Ollama `mistral` (local only) |
| `hosted-free` | OpenRouter `google/gemma-4-26b-a4b-it:free` → Ollama `mistral` |
| `gemini-free` | Gemini `gemini-flash-lite-latest` (60 s to first token, instruction continuation) → Ollama `mistral`; 120 s for the route |
| `fallback-check` | OpenRouter with a made-up key → Ollama `mistral` |
| `hosted-free-2` | OpenRouter `google/gemma-4-31b-it:free` → OpenRouter `nvidia/nemotron-3.5-lightning:free` → Ollama `mistral` |

## Result

All five requests got a 200 and a full answer. First token and total are the gateway's own figures (`ttftMs` and
`totalMs` in its log), timed from when the request arrived. Tokens are exact, not estimated.

| Route | Answered by | What happened before it | First token | Total | Tokens in / out |
|---|---|---|---|---|---|
| `default` | mistral | Nothing. The first token waited for mistral to load | 7.2 s | 9.2 s | 24 / 41 |
| `hosted-free` | mistral, as a **fallback** | OpenRouter: **429** after 0.6 s. The gateway rested that model (`restScope: model`) and moved on | 0.68 s | 2.8 s | 24 / 44 |
| `gemini-free` | **Gemini** | Nothing | 1.06 s | 1.2 s | 19 / 38 |
| `fallback-check` | mistral, as a **fallback** | OpenRouter: **401** after 0.34 s, logged as `provider_auth_failed` | 0.42 s | 2.4 s | 24 / 43 |
| `hosted-free-2` | mistral, as a **fallback** | OpenRouter gemma 31b: **429** after 0.19 s. Nemotron: an **empty answer** after 1.2 s | 2.18 s | 4.9 s | 24 / 58 |

- No answer had a mid-answer failover: every switch happened before the first token, so each one counts as a
  fallback (`fallback: true`, `failovers: 0`), which matches how the console names them.
- **The OpenRouter key is fine.** Its key endpoint answered 200: free tier, nothing used that day. The 429s came
  from the shared free capacity on those two models, not from the account. 14 free models were listed then.
- OpenRouter calls: four chats, plus the key lookup and the public model list.

## What it shows

- The three failure types the fake can't imitate on a real network all ended in a full answer: a rate limit, a
  rejected key and an empty answer. Each was logged with its cause, and the next target took over within about
  a second.
- **A fallback keeps the request alive, not its quality.** Mistral's answers to this question defined "LLM" as
  three different networking terms, while Gemini answered it correctly. Routing by task difficulty (v1.1 part 2)
  has to weigh this: a cheap target that answers isn't the same as a right answer.
- On a free tier, OpenRouter can't be relied on as the first target. Of three free models tried, none answered.

## Not covered

- One run on one day. Free-tier capacity changes from hour to hour.
- OpenRouter didn't answer a chat this time, so a real OpenRouter answer wasn't measured (one was recorded on
  release week: see `COMPLETION_CHECKLIST.md`, M9).
- The log doesn't show why nemotron's answer was empty. One possibility, not checked: it spent the 80-token cap
  on hidden reasoning.
- A real mid-answer failover wasn't attempted: real providers can't be made to break part way on command.
