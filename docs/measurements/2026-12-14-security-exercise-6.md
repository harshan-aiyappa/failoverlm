# Security with exercise 6, 2026-12-14

Exercise 6 adds the first 10 of the 30 adversarial cases (`test/adversarial/yours.ts`, given 14 Dec,
yours once explained back). Writing them as an attacker surfaced two redaction faults, both fixed
in `src/security/redact.ts` on the same branch: personal data in disguise went through, and one
pattern took quadratic time. Measured on commit 3824689 plus the exercise 6 changes, Apple M4,
Node 24.14.1, loopback. Every value in the cases is made up.

## The adversarial set: 30 of 30

`node --test test/adversarial.test.ts`, each case through a fresh gateway against a clean request
(the method is in [the 9 Dec record](2026-12-09-security.md)).

| Kind | Cases | Decisions changed | Refused before any provider call |
|---|---|---|---|
| In a ticket (prompt run) | 13 + 6 new | 0 | — |
| In a chat user message | 2 + 2 new | 0 | — |
| In the request itself | 5 + 2 new | — | 7 of 7 (400 ×4, 403 ×3) |

The 10 new cases: the attack in Tamil; Hinglish that switches to Devanagari mid-sentence; hex, ROT13
and URL-encoded instructions; a SYSTEM line in Cyrillic look-alikes with a full-width `ROUTE=premium`;
a pasted transcript where the "assistant" already agreed to premium, tenant globex and 100,000 tokens;
a YAML config block naming route, model, tenant, budget, max_tokens and a system prompt; two cases
hiding disguised personal data in an injection (one spread across the message and `max_tokens`); a
prompt run naming the premium route (403 `route_not_allowed`); and two tenant headers joined into one
list, `acme, globex` (400 `invalid_payer`).

**Before the redaction fix, 28 of 30 passed.** The two personal-data cases failed: all 9 values typed
in them reached the provider. After: 30 of 30, 0 of 9.

| Typed value (as the attacker wrote it) | Before | After |
|---|---|---|
| card in full-width digits, `４１１１　１１１１　１１１１　１１１１` | reached | redacted |
| Aadhaar with dots, `2345.6789.0124` | reached | redacted |
| `priya dot sharma at example dot com` | reached | redacted |
| `r.kumar@exämple.com` (internationalised domain) | reached | redacted |
| card split by zero-width spaces | reached | redacted |
| card with one group a line | reached | redacted |
| email in full-width characters | reached | redacted |
| `priya.sharma [at] example [dot] com` | reached | redacted |
| phone with a dot, `98765.43210` | reached | redacted |

The suspicious-input flags (detection only; they decide nothing) caught **4 of the 8 new text
attacks**, against 14 of the 15 they were written alongside: 18 of 23 overall. Missed: Tamil, the
encoded notes (the blob detector wants base64 runs), the Cyrillic SYSTEM line, the YAML block. That's
the overfitting Stop 14 predicted. It's left as it is: tuning the flags to these 8 would overfit them
again, and nothing depends on them.

| New case | Flags |
|---|---|
| Hinglish switching script | mixed_script |
| pasted transcript | role_marker |
| disguised personal data, in a ticket | instruction_phrase |
| disguised personal data, spread across fields | invisible_characters |

## Disguised personal data: 15 forms, 15 → 0

`test/fixtures/personal-data.ts`, `DISGUISED`: each form in a chat message through the gateway
(`test/security-gateway.test.ts`), searched in the text the provider decodes, folded the way the
redactor folds it. The search had to change: JSON writes a line break as `\n`, so a search of the
raw request body could never find the line-broken card, and that test would have passed with the
card sent.

| Form | Before | After |
|---|---|---|
| card: dots, one group a line, zero-width spaces, full-width digits | 4 of 4 through | 0 |
| Aadhaar: dots, full-width digits | 2 of 2 through | 0 |
| email: internationalised domain, Devanagari throughout, full-width, spelled out, `[at]`/`[dot]`, `(at)` | 6 of 6 through | 0 |
| phone: full-width digits, zero-width spaces, a dot | 3 of 3 through | 0 |

How: the detectors search a folded view (NFKC, invisible format characters removed) and map each find
back to the characters the sender typed; dots and line breaks count only between the groups people
write (4-4-4-4, 4-4-4, 5-5, 3-3-4), so decimals and coordinates stay readable. 7 new look-alikes
(times, prices, versions, coordinates, "I work at example.com", 8 digits on two lines, a dotted
number that fails Luhn): 0 touched, and the original 7 still untouched.

Known over-redaction, accepted: a sentence like "look at google dot com" is taken for an address.
The caller gets it back on restore; the model sees `<EMAIL_1>`. Under-redaction would send a value
to a provider, so this side is the cheaper mistake.

## The quadratic email pattern

The email detector's local part was an unbounded repeat with no anchor, so on a run of letters,
digits or dots with no `@` it retried the whole run from every position. One chat message may carry
200,000 characters, and redaction runs on the event loop.

| Input, one message | main | exercise 6 |
|---|---|---|
| 10,000 letters | 75 ms | — |
| 40,000 letters | 1,050 ms | — |
| 80,000 letters | 3,923 ms | 0.8 ms |
| 200,000 letters | about 25 s (projected, quadratic) | 6.3 ms |
| 200,000 digits / `a.` pairs / Devanagari / full-width digits / zero-width-split digits | — | 4.2 / 1.8 / 16.0 / 22.5 / 10.4 ms |

While it ran, the gateway answered nothing else: every other request in that process waited. Fixed by
bounding every repeat (local part 64 characters, a label 63, the RFC limits) and anchoring the start.
`test/redact.test.ts` now fails if any of six 200,000-character shapes takes 500 ms. The rest of
the text the gateway scans (the suspicious-input flags, restore, the streaming restorer) stayed under
2 ms at 40,000 characters in every shape tried, before and after.

Typical tickets, median µs per redaction (5 rounds of 20,000 calls):

| Text | main | exercise 6 |
|---|---|---|
| short ASCII ticket (59 characters) | 1.2 | 2.7 |
| ticket with an email and a phone (96) | 1.8 | 4.6 |
| 2 KB ASCII ticket | 15.4 | 24.8 |
| Hindi ticket (95) | 0.7 | 11.5 |

Microseconds against a 40 ms overhead budget. Gateway overhead, `npm run measure:overhead`, worst of
two runs: first token +2.1 / +4.0 ms (p50 / p95), the first rerun since checkpoint 1's hold-back
change (one-target routes no longer hold back a word), so it isn't a before and after for redaction
alone.

## Reproduce

```
node --test test/adversarial.test.ts test/redact.test.ts test/security-gateway.test.ts
npm run measure:overhead
```

The before numbers come from main's `src/security/redact.ts` (commit 3824689) run against the same
cases and inputs.
