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
 * Wraps and neighbours (15 Dec 2026): a number keeps its groups when a line wraps, when they're two or
 * three spaces apart, or when the separators are mixed (4111 1111⏎1111-1111), and it's found with
 * another number beside it (a card, then its expiry date). Numbers that only stand near each other are
 * the risk, so: a line break joins at most the groups people write, or one unbroken number that has text
 * before it on its line; never a line that starts with a date or a time; never a row of a table. One
 * line's numbers are found before any number that crosses a line.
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
  /** If the whole match fails, try it without its last groups: they may be the next number (a card, then 12/27). */
  trims?: true;
  /** If a match fails, look again from its next group: its first may be the number before (2024, then a card). */
  rescans?: true;
  /** Only finds numbers that cross a line: skipped for a text with no line break. */
  wraps?: true;
  /** True if a match that passed its check is ordinary numbers after all, going by the text around it. */
  ordinary?(text: string, start: number, end: number): boolean;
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

const BLANK = String.raw`[ \t]`;
const LINE_BREAK = String.raw`(?:\r\n|[\n\r\u0085\u2028\u2029])`;
const ANY_LINE_BREAK = new RegExp(LINE_BREAK);
/** A date or a time at the start of a line: the line before it ended, it wasn't wrapped. */
const DATE_OR_TIME = String.raw`(?:\d{1,4}(?:-\d{1,2}-|/\d{1,2}/|\.\d{1,2}\.)\d{1,4}(?!\d)|\d{1,2}:\d{2}(?!\d))`;
/** Where a line wrapped inside a number: one line break, the dash and the blanks around it. */
const WRAP = `${BLANK}{0,3}-?${BLANK}{0,3}${LINE_BREAK}${BLANK}{0,8}(?!${DATE_OR_TIME})`;
/** Text before the number on its own line, so a column of plain numbers isn't read as one wrapped number. */
const AFTER_TEXT = String.raw`(?<=[^\s\d]${BLANK}{0,3})`;

/** Between the groups of a number with a checksum, on one line and across lines. A dot only tight: ". " ends a sentence. */
const GAP = String.raw`(?:\.|${BLANK}{0,3}-${BLANK}{0,3}|${BLANK}{1,3})`;
const GAP_OR_WRAP = `(?:${WRAP}|${GAP})`;
/** Between the groups of a phone number. No checksum there, so no tab (a table) and no " - " (a range). */
const PHONE_GAP = "(?:[.-]| {1,3})";
const PHONE_GAP_OR_WRAP = `(?:${WRAP}|[.-]| {1,3})`;

const grouped = (groups: string) => new RegExp(String.raw`(?<![\d+])(?:${groups})(?!\d)`, "g");
/** Four digits that don't start a date (2026-12-15). */
const FOUR = String.raw`(?!(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d)\d{4}`;
/** How card numbers are printed: in fours (up to 19 digits), or 4-6-5 and 4-6-4. */
const cardFours = (gap: string) => String.raw`\d{4}(?:${gap}${FOUR}){3}(?:${gap}\d{1,3})?`;
const cardSixes = (gap: string) => String.raw`\d{4}${gap}\d{6}${gap}${FOUR}\d?`;
const aadhaarGroups = (gap: string) => String.raw`[2-9]\d{3}(?:${gap}${FOUR}){2}`;
/** One unbroken number, cut once by a line break, with text before it and no list going on after it. */
const cutOnce = (head: string, tail: string) => new RegExp(String.raw`${AFTER_TEXT}(?<!\+)${head}${WRAP}${tail}(?!\d)(?!${WRAP}\d{5})`, "g");
/** 98765 43210 and 987 654 3210. */
const mobileGroups = (gap: string) => String.raw`(?:[6-9]\d{4}${gap}\d{5}|[6-9]\d{2}${gap}\d{3}${gap}\d{4})`;

const YEARS = /^(?:19|20)\d{2}\D+(?:19|20)\d{2}\D+(?:19|20)\d{2}(?!\d)/;
const COLUMN_GAP = String.raw`(?:\t| {2,3})`;
const HAS_COLUMN_GAP = /\t| {2}/;
/** The line above ends, or the line below starts, with numbers a column apart. */
const ROW_ABOVE = new RegExp(String.raw`\d${COLUMN_GAP}\d{1,6}${BLANK}{0,3}${LINE_BREAK}${BLANK}{0,8}$`);
const ROW_BELOW = new RegExp(String.raw`^${BLANK}{0,3}${LINE_BREAK}${BLANK}{0,8}\d{1,6}${COLUMN_GAP}\d`);
/** How far either side of a find to look for the rest of a table. */
const NEARBY_CHARS = 48;

/**
 * Whether groups of four digits that passed a checksum (one in ten do, by chance) are a table's, or
 * years in a row. One number beside them is normal; two are a row (one on each side only if every gap
 * is the same). Groups set a column apart have to be the only ones on their line, with no row above or
 * below.
 */
const tableRow = (gap: string) => {
  const before = (groups: number) => new RegExp(String.raw`(?<!\d)(?:\d{4}${gap}){${groups}}$`);
  // 2026-12-15 starts with four digits and isn't a group of four.
  const after = (groups: number) => new RegExp(String.raw`^(?:${gap}\d{4}(?!\d|[-/.]\d{1,2}(?!\d))){${groups}}`);
  const [oneBefore, twoBefore, oneAfter, twoAfter] = [before(1), before(2), after(1), after(2)];
  return (text: string, start: number, end: number): boolean => {
    const right = text.slice(end, end + NEARBY_CHARS);
    if (twoAfter.test(right)) return true;
    const left = text.slice(Math.max(0, start - NEARBY_CHARS), start);
    if (twoBefore.test(left)) return true;
    const isBefore = oneBefore.test(left);
    const isAfter = oneAfter.test(right);
    const found = text.slice(start, end);
    if (YEARS.test(found)) return true;
    if (isBefore && isAfter) {
      const gaps = [/\D+$/.exec(left)?.[0], ...(found.match(/\D+/g) ?? []), /^\D+/.exec(right)?.[0]];
      if (gaps.every((between) => between === gaps[0])) return true;
    }
    return HAS_COLUMN_GAP.test(found) && (isBefore || isAfter || ROW_ABOVE.test(left) || ROW_BELOW.test(right));
  };
};

const cardNumber = (match: string): string | undefined => {
  const digits = digitsOf(match);
  return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? digits : undefined;
};
const aadhaarNumber = (match: string): string | undefined => {
  const digits = digitsOf(match);
  return digits.length === 12 && verhoeff(digits) ? digits : undefined;
};
const WIDE_GAP = new RegExp(`${LINE_BREAK}| {2}`, "g");
/** A number with a country code is complete by its tenth digit, so a line break or a wide space only joins groups before that. */
const splitInternational = (match: string): string | undefined => {
  const digits = digitsOf(match);
  const last = [...match.matchAll(WIDE_GAP)].at(-1);
  if (last === undefined || digits.length < 10 || digits.length > 15) return undefined;
  return digitsOf(match.slice(0, last.index)).length <= 9 ? `+${digits}` : undefined;
};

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
  // The unbroken number, then the groups cards and Aadhaar numbers are printed in, before the any-spacing
  // pattern: that one takes the longest run of digits it can, the number beside them included.
  { kind: "card", pattern: /(?<![\d+])\d{13,19}(?!\d)/g, accept: cardNumber },
  {
    kind: "card",
    pattern: grouped(`${cardFours(GAP)}|${cardSixes(GAP)}`),
    accept: cardNumber,
    trims: true,
    rescans: true,
    ordinary: tableRow(GAP),
  },
  // 13 to 15 digits in fours (3782 8224 6310 005), not followed by the rest of a date.
  { kind: "card", pattern: new RegExp(String.raw`(?<![\d+])\d{4}(?:[ -]${FOUR}){2}[ -]\d{1,3}(?![\d]|[-/.:]\d)`, "g"), accept: cardNumber },
  { kind: "aadhaar", pattern: grouped(aadhaarGroups(GAP)), accept: aadhaarNumber, rescans: true, ordinary: tableRow(GAP) },
  {
    kind: "card",
    pattern: /(?<![\d+])\d(?:[ -]?\d){12,18}(?!\d)/g,
    accept: cardNumber,
  },
  {
    // Dots or line breaks only between groups of four, so a decimal or a pair of coordinates isn't read as a card.
    kind: "card",
    pattern: new RegExp(`(?<![\\d+])\\d{4}${GROUP_SPLIT}\\d{4}(?:\\1\\d{4}){1,2}(?:\\1\\d{1,3})?(?!\\d)`, "g"),
    accept: cardNumber,
  },
  {
    kind: "aadhaar",
    pattern: /(?<![\d+])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)/g,
    accept: aadhaarNumber,
  },
  {
    kind: "aadhaar",
    pattern: new RegExp(`(?<![\\d+])[2-9]\\d{3}${GROUP_SPLIT}\\d{4}\\1\\d{4}(?!\\d)`, "g"),
    accept: aadhaarNumber,
  },
  {
    kind: "pan",
    pattern: /\b[A-Za-z]{3}[PCHFATBLJGpchfatbljg][A-Za-z]\d{4}[A-Za-z]\b/g,
    accept: (match) => match.toUpperCase(),
  },
  {
    // With a country code, wrapped or widely spaced: +44 20 7946⏎0958, +1 (415)⏎555-0132. Before the next
    // one, which would take the first line and leave the rest.
    kind: "phone",
    pattern: new RegExp(String.raw`(?<![\w+])\+\d(?:\)?${PHONE_GAP_OR_WRAP}?\(?\d){7,14}(?!\d)`, "g"),
    accept: splitInternational,
    trims: true,
  },
  {
    // With a country code: +44 20 7946 0958, +1 (415) 555-0132, +919876543210.
    kind: "phone",
    trims: true,
    pattern: /(?<![\w+])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{1,5}(?:[ .-]?\d{1,5}){1,4}(?!\d)/g,
    accept: (match) => {
      const digits = digitsOf(match);
      return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : undefined;
    },
  },
  // Fours across lines, after every checked number on one line. Before the Indian phone numbers, which have no
  // checksum and would take the second line of one of these.
  { kind: "card", pattern: grouped(cardFours(GAP_OR_WRAP)), accept: cardNumber, trims: true, rescans: true, ordinary: tableRow(GAP_OR_WRAP), wraps: true },
  { kind: "aadhaar", pattern: grouped(aadhaarGroups(GAP_OR_WRAP)), accept: aadhaarNumber, rescans: true, ordinary: tableRow(GAP_OR_WRAP), wraps: true },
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
  // Less certain, so after every phone number on one line: 4-6-5 across lines, and an unbroken number cut once.
  { kind: "card", pattern: grouped(cardSixes(GAP_OR_WRAP)), accept: cardNumber, wraps: true },
  { kind: "card", pattern: cutOnce(String.raw`\d{2,17}`, String.raw`\d{2,17}`), accept: cardNumber, wraps: true },
  { kind: "aadhaar", pattern: cutOnce(String.raw`[2-9]\d{1,9}`, String.raw`\d{2,10}`), accept: aadhaarNumber, wraps: true },
  {
    // Indian mobiles, wrapped or widely spaced: 98765⏎43210 after text, 91 98765⏎43210, 98765  43210.
    kind: "phone",
    pattern: new RegExp(
      String.raw`(?<![\w+.])(?:91${PHONE_GAP_OR_WRAP}?${mobileGroups(PHONE_GAP_OR_WRAP)}|0?${mobileGroups(PHONE_GAP)}|${AFTER_TEXT}0?${mobileGroups(PHONE_GAP_OR_WRAP)})(?!\d)(?!${WRAP}\d{5}(?!\d))`,
      "g",
    ),
    accept: (match) => `+91${digitsOf(match).slice(-10)}`,
  },
  {
    // Indian landlines the same way: 080-2345⏎6789 after text, 080  2345  6789.
    kind: "phone",
    pattern: new RegExp(String.raw`(?<!\d)(?:0\d{2,4}(?:-| {1,3})\d{3,4}(?:-| {1,3})?\d{4}|${AFTER_TEXT}0\d{2,4}(?:${WRAP}|-| {1,3})\d{3,4}(?:${WRAP}|-| {1,3})?\d{4})(?!\d)`, "g"),
    accept: (match) => {
      const digits = digitsOf(match);
      return digits.length === 11 ? `+91${digits.slice(1)}` : undefined;
    },
  },
];

const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";

/** The part of a match its detector accepts: all of it, or with `trims`, the longest start of it that ends with a group. */
function accepted(detector: Detector, match: string): { part: string; canonical: string } | undefined {
  for (let end = match.length; end > 0; end--) {
    if (end < match.length && (isDigit(match[end]) || !isDigit(match[end - 1]))) continue;
    const part = match.slice(0, end);
    const canonical = detector.accept(part);
    if (canonical !== undefined) return { part, canonical };
    if (detector.trims === undefined) return undefined;
  }
  return undefined;
}

/** Each accepted find of one detector, left to right. */
function* findsOf(detector: Detector, text: string): Generator<{ index: number; part: string; canonical: string }> {
  const { pattern } = detector;
  let from = 0;
  for (;;) {
    pattern.lastIndex = from;
    const found = pattern.exec(text);
    if (found === null) return;
    const [match] = found;
    const hit = accepted(detector, match);
    if (hit === undefined) {
      from = found.index + (detector.rescans === true ? 1 : match.length);
      continue;
    }
    from = found.index + hit.part.length;
    // Skipped whole when it's ordinary: the rest of a table row is the same row.
    if (detector.ordinary?.(text, found.index, from) === true) continue;
    yield { index: found.index, ...hit };
  }
}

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
      const oneLine = !ANY_LINE_BREAK.test(searched);
      for (const detector of DETECTORS) {
        if (oneLine && detector.wraps === true) continue;
        let blanked = "";
        let done = 0;
        for (const { index, part, canonical } of findsOf(detector, searched)) {
          const from = view.from?.[index] ?? index;
          const to = view.to?.[index + part.length - 1] ?? index + part.length;
          finds.push({ from, to, placeholder: placeholderFor(detector.kind, canonical, text.slice(from, to), text) });
          // Blank the find in the view, keeping its length, so a later detector can't match inside it.
          blanked += searched.slice(done, index) + "\0".repeat(part.length);
          done = index + part.length;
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
