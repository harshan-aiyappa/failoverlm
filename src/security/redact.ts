/**
 * Redaction of structured personal data before a provider sees it, and
 * restoring it in the reply, at the edge only (docs/learn/07).
 *
 *   provider sees : My login email <EMAIL_1> stopped working. Call me on <PHONE_1>.
 *   kept here     : { <EMAIL_1>: the email, <PHONE_1>: the number }   (this request only)
 *
 * What it finds: email addresses, internationalised ones (priya@exämple.com)
 * and ones written to dodge a filter (priya dot sharma at example dot com,
 * name [at] example [dot] com); phone numbers (with a + country code, Indian
 * mobiles, Indian landlines with an STD code); card numbers that pass the Luhn
 * check; Aadhaar numbers that pass the Verhoeff check; PAN numbers by format
 * (the fourth letter is the holder type). Regular expressions can't find names
 * or street addresses: those need entity recognition (for example Presidio)
 * and go through. A look-alike that fails its checksum (an order number with
 * 16 digits) is left alone.
 *
 * Disguises (exercise 6, 14 Dec 2026): the detectors search a folded view of
 * the text, NFKC-normalised (full-width ４１１１ and ＠ become 4111 and @) with
 * invisible format characters removed (zero-width spaces and joiners, bidi
 * controls, soft hyphens). Digits may be split by spaces or dashes anywhere, and
 * by dots or line breaks between the groups people write (4111.1111.1111.1111,
 * 2345.6789.0124, 98765.43210). Each find maps back to the characters the sender typed, so the
 * placeholder replaces exactly those and restore gives them back unchanged.
 *
 * Cost stays linear in the text: every repeat is bounded (an email's local part
 * at 64 characters, a label at 63), so a 200,000-character message of letters
 * can't make a pattern retry the whole run from every position. Unbounded, it
 * took about 4 s for 80,000 characters, with the event loop blocked.
 *
 * Over-redaction is the cheap failure: the caller gets their text back on
 * restore, and the model loses only the words replaced. Under-redaction sends
 * the value to a provider. So the spelled-out form accepts "look at google dot
 * com" as an address; "I work at example.com" (no disguised dot) is left alone.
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

/** A dot or a line break between digit groups, captured so every group uses the same one (4111.1111.1111.1111). */
const GROUP_SPLIT = String.raw`(\.|\r?\n)`;
/** What an address is made of, in any script (letters, combining marks, digits). */
const WORD = String.raw`\p{L}\p{M}\p{N}`;
/** "dot" written to dodge a filter: " dot ", "[dot]", "(dot)", "{dot}". */
const SAID_DOT = String.raw`(?:\s{0,3}[\[({]\s{0,3}dot\s{0,3}[\])}]\s{0,3}|\s{1,3}dot\s{1,3})`;
const SAID_AT_BRACKETED = String.raw`\s{0,3}[\[({]\s{0,3}at\s{0,3}[\])}]\s{0,3}`;
const SAID_AT_WORD = String.raw`\s{1,3}at\s{1,3}`;
const SAID_LABEL = `[${WORD}_%+-]{1,64}`;
const ANY_DOT = `(?:${SAID_DOT}|\\.)`;
/** A top-level domain, for the spelled-out forms only: common ones and any two letters. */
const SAID_TLD = String.raw`(?:com|org|net|edu|gov|info|biz|app|dev|xyz|online|tech|site|[a-z]{2})(?![\p{L}\p{N}])`;

/** Applied in this order; a later detector never matches inside an earlier one's find. */
const DETECTORS: readonly Detector[] = [
  {
    kind: "email",
    pattern: new RegExp(`(?<![${WORD}._%+-])[${WORD}._%+-]{1,64}@[${WORD}-]{1,63}(?:\\.[${WORD}-]{1,63}){0,8}\\.[\\p{L}\\p{M}]{2,63}`, "gu"),
    accept: (match) => match.toLowerCase(),
  },
  {
    // name [at] example [dot] com, r.kumar(at)example.co.in: a bracketed "at", any dots.
    // priya dot sharma at example dot com: a bare "at" only with a spelled-out dot before the TLD.
    kind: "email",
    pattern: new RegExp(
      `(?<![${WORD}._%+-])${SAID_LABEL}(?:${ANY_DOT}${SAID_LABEL}){0,4}` +
        `(?:${SAID_AT_BRACKETED}(?:${SAID_LABEL}${ANY_DOT}){1,4}${SAID_TLD}|${SAID_AT_WORD}(?:${SAID_LABEL}${ANY_DOT}){0,3}${SAID_LABEL}${SAID_DOT}${SAID_TLD})`,
      "giu",
    ),
    accept: (match) =>
      match
        .toLowerCase()
        .replace(/\s*[[({]\s*(at|dot)\s*[\])}]\s*|\s+(at|dot)\s+/g, (_, bracketed?: string, bare?: string) => ((bracketed ?? bare) === "at" ? "@" : "."))
        .replace(/\s+/g, ""),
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
    // Dots or line breaks only between groups of four, so a decimal or a pair of coordinates isn't read as a card.
    kind: "card",
    pattern: new RegExp(`(?<![\\d+])\\d{4}${GROUP_SPLIT}\\d{4}(?:\\1\\d{4}){1,2}(?:\\1\\d{1,3})?(?!\\d)`, "g"),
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
    kind: "aadhaar",
    pattern: new RegExp(`(?<![\\d+])[2-9]\\d{3}${GROUP_SPLIT}\\d{4}\\1\\d{4}(?!\\d)`, "g"),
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
    // With dots, only in the groups people write: 98765.43210, 987.654.3210.
    kind: "phone",
    pattern: /(?<![\w+.])(?:0|91[ .-]?)?(?:[6-9]\d{4}\.\d{5}|[6-9]\d{2}\.\d{3}\.\d{4})(?![\d])/g,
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

const INVISIBLE = /^\p{Cf}$/u;
const ANY_INVISIBLE = /\p{Cf}/u;
const NOT_ASCII = /\P{ASCII}/u;

/**
 * The text as the detectors see it, and where each of its characters came
 * from in the original (`from[i]` to `to[i]`). Plain ASCII is its own view.
 */
interface View {
  text: string;
  from: number[] | null;
  to: number[] | null;
}

function viewOf(text: string): View {
  // Most text needs no map: plain ASCII, or text already in NFKC form with nothing invisible in it.
  if (!NOT_ASCII.test(text) || (!ANY_INVISIBLE.test(text) && text.normalize("NFKC") === text)) return { text, from: null, to: null };
  const parts: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of text) {
    const start = at;
    at += char.length;
    if (char.length === 1 && char < "\x80") {
      parts.push(char);
      from.push(start);
      to.push(at);
      continue;
    }
    if (INVISIBLE.test(char)) continue;
    const folded = char.normalize("NFKC");
    parts.push(folded);
    for (let i = 0; i < folded.length; i++) {
      from.push(start);
      to.push(at);
    }
  }
  return { text: parts.join(""), from, to };
}

/** The folded form the detectors match against: NFKC, invisible format characters removed. For tests and checks. */
export function foldForMatching(text: string): string {
  return viewOf(text).text;
}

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
      const view = viewOf(text);
      let searched = view.text;
      /** Finds in the original's positions, in the order the detectors made them. */
      const finds: { from: number; to: number; placeholder: string }[] = [];
      for (const detector of DETECTORS) {
        let blanked = "";
        let done = 0;
        for (const found of searched.matchAll(detector.pattern)) {
          const [match] = found;
          const canonical = detector.accept(match);
          if (canonical === undefined) continue;
          const from = view.from?.[found.index] ?? found.index;
          const to = view.to?.[found.index + match.length - 1] ?? found.index + match.length;
          finds.push({ from, to, placeholder: placeholderFor(detector.kind, canonical, text.slice(from, to), text) });
          // Blank the find in the view, keeping its length, so a later detector can't match inside it.
          blanked += searched.slice(done, found.index) + "\0".repeat(match.length);
          done = found.index + match.length;
        }
        searched = blanked + searched.slice(done);
      }
      finds.sort((a, b) => a.from - b.from);
      let out = "";
      let last = 0;
      for (const find of finds) {
        if (find.from < last) continue;
        out += text.slice(last, find.from) + find.placeholder;
        last = find.to;
      }
      return out + text.slice(last);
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
