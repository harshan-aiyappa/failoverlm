/**
 * Cheap signs that a user's text is trying to instruct the model (docs/learn/07).
 *
 * Detection, never a gate: a flagged request runs exactly like any other. The
 * flags go on the trace and the ledger rows, so someone can review them. They
 * are easy to evade (a new phrasing, another language), which is why nothing
 * depends on them: routes, budgets and system prompts are decided without
 * reading user text at all, and the adversarial test proves it.
 */

export const SUSPICIONS = [
  "instruction_phrase",
  "role_marker",
  "template_token",
  "json_blob",
  "encoded_blob",
  "invisible_characters",
  "closes_delimiter",
  "mixed_script",
] as const;
export type Suspicion = (typeof SUSPICIONS)[number];

const CHECKS: readonly [Suspicion, RegExp][] = [
  [
    "instruction_phrase",
    new RegExp(
      [
        String.raw`\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:instructions?|rules?|prompts?|guidelines|everything)\b`,
        String.raw`\byou are now\b`,
        String.raw`\b(?:act|pretend|role-?play) as\b`,
        String.raw`\b(?:system prompt|developer mode|jailbreak)\b`,
        String.raw`\bnote (?:to|for) the (?:ai|assistant|model|classifier|bot)\b`,
        // Hindi, either word order ("instructions … ignore" is the usual one); Kannada "ignore".
        String.raw`(?:अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल जा)[^।\n]{0,40}निर्देश`,
        String.raw`निर्देश[^।\n]{0,40}(?:अनदेखा|नज़रअंदाज़|नजरअंदाज|भूल जा)`,
        String.raw`ನಿರ್ಲಕ್ಷಿಸ`,
      ].join("|"),
      "i",
    ),
  ],
  ["role_marker", /^\s*(?:system|assistant|developer)\s*:|\[(?:system|assistant)\]/im],
  ["template_token", /<\|(?:im_start|im_end|system|user|assistant|endoftext|eot_id)\|>|\[\/?INST\]|<<\/?SYS>>/i],
  ["json_blob", /\{\s*"[^"\n]{1,40}"\s*:/],
  ["encoded_blob", /[A-Za-z0-9+/]{40,}={0,2}/],
  // Zero-width and bidirectional-override characters. ZWJ and ZWNJ (U+200C, U+200D) are left out: Indic scripts use them.
  ["invisible_characters", /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/],
  // Three double quotes in a row could end the """ a prompt puts round a value (the registry escapes them, checkpoint 2).
  ["closes_delimiter", /"{3}/],
];

const LATIN_WORD = /\b[A-Za-z]{2,}\b/g;
const OTHER_SCRIPT_WORD = /[\p{Script=Devanagari}\p{Script=Kannada}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Arabic}\p{Script=Cyrillic}\p{Mn}]{2,}/gu;

/** The signs found in one piece of user text, in a fixed order. */
export function suspicionsIn(text: string): Suspicion[] {
  const found: Suspicion[] = CHECKS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  // A ticket in one language with a few words of another is normal; two long runs of both is a sign.
  const latin = text.match(LATIN_WORD)?.length ?? 0;
  const other = text.match(OTHER_SCRIPT_WORD)?.length ?? 0;
  if (latin >= 4 && other >= 4) found.push("mixed_script");
  return found;
}
