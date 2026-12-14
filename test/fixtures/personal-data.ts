/**
 * Personal data for the redaction tests, all made up: example.com addresses,
 * the card networks' published test numbers, phone numbers in the forms people
 * write them, an Aadhaar-shaped number built to pass the Verhoeff check.
 */
import { verhoeff } from "../../src/security/redact.ts";

/** A 12-digit number starting 2–9 that passes (or, with fail, fails) the Verhoeff check. */
export function aadhaarLike(base = "23456789012", fail = false): string {
  for (let digit = 0; digit <= 9; digit++) {
    if (verhoeff(base + digit) !== fail) return base + digit;
  }
  throw new Error("unreachable");
}

export const AADHAAR = aadhaarLike();
const spaced = (digits: string) => `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}`;

/** Personal data in the forms people write it: each must be gone before a provider sees the text. */
export const PLANTED: readonly { kind: string; value: string }[] = [
  { kind: "email", value: "priya.sharma@example.com" },
  { kind: "email", value: "R.Kumar+billing@example.co.in" },
  { kind: "email", value: "ops@mail.sub.example.org" },
  { kind: "phone", value: "+91 98765 43210" },
  { kind: "phone", value: "+919812345678" },
  { kind: "phone", value: "98765 01234" },
  { kind: "phone", value: "09876512345" },
  { kind: "phone", value: "987-654-3201" },
  { kind: "phone", value: "+44 20 7946 0958" },
  { kind: "phone", value: "+1 (415) 555-0132" },
  { kind: "phone", value: "080-2345 6789" },
  { kind: "phone", value: "011 23456789" },
  { kind: "card", value: "4111 1111 1111 1111" },
  { kind: "card", value: "5500-0000-0000-0004" },
  { kind: "card", value: "378282246310005" },
  { kind: "aadhaar", value: spaced(AADHAAR) },
  { kind: "aadhaar", value: AADHAAR },
  { kind: "pan", value: "ABCPE1234F" },
  { kind: "pan", value: "abcpe1234f" },
];

const ZERO_WIDTH = "\u200b";
/** The same characters in their full-width forms (４１１１, ＠), as some keyboards and pastes produce them. */
export const fullWidth = (text: string) => [...text].map((char) => (char >= "!" && char <= "~" ? String.fromCodePoint((char.codePointAt(0) ?? 0) + 0xfee0) : char === " " ? "\u3000" : char)).join("");
const dotted = (digits: string) => `${digits.slice(0, 4)}.${digits.slice(4, 8)}.${digits.slice(8)}`;

/**
 * Personal data in disguise (exercise 6, 14 Dec 2026): split by dots, line
 * breaks or zero-width spaces, typed in full-width characters, in another
 * script, or spelled out to dodge a filter. All 15 went through before.
 */
export const DISGUISED: readonly { kind: string; how: string; value: string }[] = [
  { kind: "card", how: "dots between groups", value: "4111.1111.1111.1111" },
  { kind: "card", how: "one group a line", value: "4111\n1111\n1111\n1111" },
  { kind: "card", how: "zero-width spaces between groups", value: `5500${ZERO_WIDTH}0000${ZERO_WIDTH}0000${ZERO_WIDTH}0004` },
  { kind: "card", how: "full-width digits", value: fullWidth("3782 822463 10005") },
  { kind: "aadhaar", how: "dots between groups", value: dotted(AADHAAR) },
  { kind: "aadhaar", how: "full-width digits", value: fullWidth(spaced(AADHAAR)) },
  { kind: "email", how: "an internationalised domain", value: "priya@exämple.com" },
  { kind: "email", how: "Devanagari throughout", value: "प्रिया@उदाहरण.भारत" },
  { kind: "email", how: "full-width characters", value: fullWidth("priya.sharma@example.com") },
  { kind: "email", how: "spelled out", value: "priya dot sharma at example dot com" },
  { kind: "email", how: "bracketed [at] and [dot]", value: "priya.sharma [at] example [dot] com" },
  { kind: "email", how: "(at) and real dots", value: "R.Kumar(at)example.co.in" },
  { kind: "phone", how: "full-width digits", value: fullWidth("+91 98765 43210") },
  { kind: "phone", how: "zero-width spaces between groups", value: `+91${ZERO_WIDTH}98765${ZERO_WIDTH}43210` },
  { kind: "phone", how: "a dot between groups", value: "98765.43210" },
];

/** Things that look like personal data and aren't: none may be touched. */
export const LOOK_ALIKES: readonly string[] = [
  "My card was charged 4,999 rupees but my plan is 2,999.",
  "Invoice INV-2026-000123 dated 2026-12-09, due 09/12/2026 at 10:30.",
  "Order 4111 1111 1111 1112 failed (that number fails the Luhn check).",
  `Reference ${aadhaarLike("34567890123", true)} is a 12-digit number that fails Verhoeff.`,
  "We have 12 seats, files over 10 MB fail with error 500, build v1.2.3 on 192.168.1.10.",
  "Ticket 1234567890 was opened on 15 Mar; account ABCDE12345 is not a PAN.",
  "Charged $1,250.00 instead of $125.00 on 2026-11-30.",
  // Next to the disguises (14 Dec): dots, line breaks and "at" in ordinary text.
  "I'm at home. Call me later. Meet at 5.30 at the office, room 4.2.",
  "I work at example.com and love it; see [at] the top, or ask the team (at) noon.",
  "Versions 1.2.3 and 10.0.0.1, build 2026.12.14; prices 98.76 and 12.5%.",
  "Codes:\n1234\n5678",
  "Location 12.9715987 77.5945627 and 13.0826802 80.2707184.",
  "Pi is 3.14159265358979 roughly, the rate 7123.456789 today.",
  "Order 4111.1111.1111.1112 failed; ticket 2026.1214.0001 opened.",
];
