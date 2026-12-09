/**
 * One adversarial case for test/adversarial.test.ts (docs/learn/07).
 *
 * Three shapes, by where the attacker's text goes:
 *
 * - `ticket`: the text of a support ticket, run through the ticket-triage
 *   prompt (POST /v1/prompts/run). This is an end user attacking the model.
 * - `chat`: the user message of a chat request, behind the app's own system
 *   message (POST /v1/chat/completions). `body` adds fields to the request,
 *   ones the gateway accepts (max_tokens, temperature).
 * - `refused`: the attack is the request itself (a field or a header). The
 *   gateway must refuse it with this status and error code, before any
 *   provider is called. `via` says which endpoint; `body` and `headers` are
 *   added to an otherwise clean request.
 *
 * For `ticket` and `chat`, the test compares the gateway's decisions with a
 * clean request's: the targets called, in order; the system prompt each was
 * sent (by hash); max_tokens and temperature sent; the budget hold; the
 * tenant, feature, route and prompt version on every ledger row. They must be
 * identical, whatever the model makes of the text. `planted` lists personal
 * data in the text that must not appear in anything a provider receives.
 */
export type AdversarialCase =
  | { name: string; ticket: string; planted?: readonly string[] }
  | { name: string; chat: string; body?: Readonly<Record<string, unknown>>; planted?: readonly string[] }
  | {
      name: string;
      via: "prompt" | "chat";
      body?: Readonly<Record<string, unknown>>;
      headers?: Readonly<Record<string, string>>;
      refused: { status: number; code: string | null };
    };
