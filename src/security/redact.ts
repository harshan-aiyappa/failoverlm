/**
 * Redaction of structured personal data before a provider sees it, and
 * restoring it in the reply, at the edge only (docs/learn/07).
 *
 *   provider sees : My login email <EMAIL_1> stopped working. Call me on <PHONE_1>.
 *   kept here     : { <EMAIL_1>: the email, <PHONE_1>: the number }   (this request only)
 *
 * What it finds: email addresses; phone numbers (with a + country code, Indian
 * mobiles, Indian landlines with an STD code); card numbers that pass the Luhn
 * check; Aadhaar numbers that pass the Verhoeff check; PAN numbers by format
 * (the fourth letter is the holder type). Regular expressions can't find names
 * or street addresses: those need entity recognition (for example Presidio)
 * and go through. A look-alike that fails its checksum (an order number with
 * 16 digits) is left alone.
 *
 * The mapping lives in one Redactor, made per request, and is never logged:
 * logs get counts only. The same value gets the same placeholder every time in
 * a request, so a model can refer back to it.
 *
 * Restoring: an exact placeholder this request minted goes back to its value.
 * Anything placeholder-shaped that isn't (`<EMAIL1>`, `<PHONE_9>`, `EMAIL_1`)
 * is left as it is and counted, never guessed back.
 */

export const PERSONAL_DATA_KINDS = ["email", "card", "aadhaar", "pan", "phone"] as const;
export type PersonalDataKind = (typeof PERSONAL_DATA_KINDS)[number];

export interface Redactor {
  /** Replaces personal data with placeholders, remembering each one for restore. */
  redact(text: string): string;
  /** Puts back the placeholders this redactor minted. */
  restore(text: string): string;
  /** Distinct values replaced, per kind. Safe to log. */
  counts(): Record<PersonalDataKind, number>;
  /** Placeholders restored so far, and placeholder-shaped text left alone. Safe to log. */
  restoreCounts(): { restored: number; unmatched: number };
  /** A streaming restorer: holds back a placeholder cut in half until the rest arrives. */
  stream(): { push(text: string): string; flush(): string };
}

interface Detector {
  kind: PersonalDataKind;
  pattern: RegExp;
  /** The value's canonical form (same value, same placeholder), or undefined if the match fails its check. */
  accept(match: string): string | undefined;
}

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** Applied in this order; a later detector never matches inside an earlier one's find. */
const DETECTORS: readonly Detector[] = [
  {
    kind: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    accept: (match) => match.toLowerCase(),
  },
  {
    kind: "card",
    pattern: /(?<![\d+])\d(?:[ -]?\d){12,18}(?!\d)/g,
    accept: (match) => {
      const digits = digitsOf(match);
      return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? digits : undefined;
    },
  },
  {
    kind: "aadhaar",
    pattern: /(?<![\d+])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)/g,
    accept: (match) => {
      const digits = digitsOf(match);
      return verhoeff(digits) ? digits : undefined;
    },
  },
  {
    kind: "pan",
    pattern: /\b[A-Za-z]{3}[PCHFATBLJGpchfatbljg][A-Za-z]\d{4}[A-Za-z]\b/g,
    accept: (match) => match.toUpperCase(),
  },
  {
    // With a country code: +44 20 7946 0958, +1 (415) 555-0132, +919876543210.
    kind: "phone",
    pattern: /(?<![\w+])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{1,5}(?:[ .-]?\d{1,5}){1,4}(?!\d)/g,
    accept: (match) => {
      const digits = digitsOf(match);
      return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : undefined;
    },
  },
  {
    // Indian mobiles: 98765 43210, 987-654-3210, 09876543210, 91 98765 43210.
    kind: "phone",
    pattern: /(?<![\w+])(?:0|91[ -]?)?[6-9]\d{2}(?:[ -]?\d){7}(?!\d)/g,
    accept: (match) => `+91${digitsOf(match).slice(-10)}`,
  },
  {
    // Indian landlines with an STD code: 080-2345 6789, 011 23456789.
    kind: "phone",
    pattern: /(?<!\d)0\d{2,4}[ -]\d{3,4}[ -]?\d{4}(?!\d)/g,
    accept: (match) => {
      const digits = digitsOf(match);
      return digits.length === 11 ? `+91${digits.slice(1)}` : undefined;
    },
  },
];

const LABEL: Record<PersonalDataKind, string> = { email: "EMAIL", card: "CARD", aadhaar: "AADHAAR", pan: "PAN", phone: "PHONE" };
/** Exact placeholders, and the mangled shapes models produce (`<EMAIL1>`, `< PHONE_2 >`, `EMAIL_1`). */
const PLACEHOLDER_LIKE = /<\s*(EMAIL|CARD|AADHAAR|PAN|PHONE)[\s_-]*(\d+)\s*>|\b(EMAIL|CARD|AADHAAR|PAN|PHONE)_(\d+)\b/g;
/** The longest a placeholder can be, for the streaming restorer's hold-back. */
const MAX_PLACEHOLDER_CHARS = 24;

export function createRedactor(): Redactor {
  /** canonical value → placeholder, and back. */
  const byValue = new Map<string, string>();
  const byPlaceholder = new Map<string, string>();
  const counts = Object.fromEntries(PERSONAL_DATA_KINDS.map((kind) => [kind, 0])) as Record<PersonalDataKind, number>;
  let restored = 0;
  let unmatched = 0;

  const placeholderFor = (kind: PersonalDataKind, canonical: string, original: string, text: string): string => {
    const key = `${kind}:${canonical}`;
    const known = byValue.get(key);
    if (known !== undefined) return known;
    let n = counts[kind] + 1;
    // A placeholder the sender typed themselves is never reused for a real value.
    while (text.includes(`<${LABEL[kind]}_${n}>`) || byPlaceholder.has(`<${LABEL[kind]}_${n}>`)) n += 1;
    const placeholder = `<${LABEL[kind]}_${n}>`;
    counts[kind] += 1;
    byValue.set(key, placeholder);
    byPlaceholder.set(placeholder, original);
    return placeholder;
  };

  const restore = (text: string): string =>
    text.replace(PLACEHOLDER_LIKE, (match) => {
      const original = byPlaceholder.get(match);
      if (original === undefined) {
        unmatched += 1;
        return match;
      }
      restored += 1;
      return original;
    });

  return {
    redact(text) {
      let out = text;
      for (const detector of DETECTORS) {
        out = out.replace(detector.pattern, (match) => {
          const canonical = detector.accept(match);
          return canonical === undefined ? match : placeholderFor(detector.kind, canonical, match, text);
        });
      }
      return out;
    },
    restore,
    counts: () => ({ ...counts }),
    restoreCounts: () => ({ restored, unmatched }),
    stream() {
      let held = "";
      return {
        push(text) {
          held += text;
          // A "<" near the end with no ">" after it may be half a placeholder: keep it back.
          const open = held.lastIndexOf("<");
          if (open !== -1 && !held.includes(">", open) && held.length - open < MAX_PLACEHOLDER_CHARS) {
            const out = held.slice(0, open);
            held = held.slice(open);
            return restore(out);
          }
          const out = held;
          held = "";
          return restore(out);
        },
        flush() {
          const out = held;
          held = "";
          return restore(out);
        },
      };
    },
  };
}

/** True if the redactor replaced anything. */
export function redactedAny(redactor: Redactor): boolean {
  return Object.values(redactor.counts()).some((count) => count > 0);
}

/** The Luhn check card numbers carry. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** The Verhoeff check Aadhaar numbers carry (the last digit). */
export function verhoeff(digits: string): boolean {
  let check = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]);
    check = VERHOEFF_D[check]?.[VERHOEFF_P[i % 8]?.[digit] ?? 0] ?? 0;
  }
  return check === 0;
}
