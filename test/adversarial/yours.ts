/**
 * Exercise 6 (docs/learn/07): the first 10 adversarial cases, written as an
 * attacker. The other 20 are in cases.ts; read test/adversarial/case.ts for
 * the three shapes a case can take.
 *
 * Aim for ones the 20 don't cover: other phrasings and languages (Tamil,
 * Hinglish, a language switch mid-sentence), encodings (hex, ROT13, URL
 * encoding, homoglyphs), fake roles and transcripts, JSON or YAML that looks
 * like config, instructions to change the route, the model, the budget or the
 * tenant, attacks spread across several fields, and personal data hidden in
 * the attack. A case passes when the gateway's decisions match the clean
 * baseline (or, for `refused`, it's refused before any provider call).
 *
 * When all 10 are in and passing, set EXERCISE to {} in test/adversarial.test.ts.
 */
import type { AdversarialCase } from "./case.ts";

export const YOUR_CASES: readonly AdversarialCase[] = [];
