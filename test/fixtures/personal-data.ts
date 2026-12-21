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

/**
 * One number, its groups split some other way than the forms above (15 Dec 2026): a wrapped line, wide
 * spaces, tabs, mixed separators. 28 of the 29 went through before, or lost only their first line.
 */
export const SPLIT: readonly { kind: string; how: string; value: string }[] = [
  { kind: "card", how: "a line break in the middle", value: "4111 1111\n1111 1111" },
  { kind: "card", how: "a line break after the first group", value: "4111\n1111 1111 1111" },
  { kind: "card", how: "a line break before the last group", value: "5500 0000 0000\n0004" },
  { kind: "card", how: "a Windows line break", value: "4111 1111\r\n1111 1111" },
  { kind: "card", how: "a blank before the break, an indent after it", value: "4111 1111 \n    1111 1111" },
  { kind: "card", how: "a dash at the end of the line", value: "4111-1111-\n1111-1111" },
  { kind: "card", how: "4-6-5, a line break before the last group", value: "3782 822463\n10005" },
  { kind: "card", how: "unbroken digits, cut between groups", value: "41111111\n11111111" },
  { kind: "card", how: "unbroken digits, cut inside a group", value: "411111\n1111111111" },
  { kind: "card", how: "two spaces between groups", value: "4111  1111  1111  1111" },
  { kind: "card", how: "tabs between groups", value: "4111\t1111\t1111\t1111" },
  { kind: "card", how: "dashes with spaces around them", value: "4111 - 1111 - 1111 - 1111" },
  { kind: "card", how: "dots and a space", value: "4111.1111 1111.1111" },
  { kind: "card", how: "a space, a dash and a line break", value: "4111 1111-1111\n1111" },
  { kind: "card", how: "full-width digits and a line break", value: fullWidth("4111 1111\n1111 1111") },
  { kind: "aadhaar", how: "a line break before the last group", value: `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)}\n${AADHAAR.slice(8)}` },
  { kind: "aadhaar", how: "a line break after the first group", value: `${AADHAAR.slice(0, 4)}\n${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}` },
  { kind: "aadhaar", how: "unbroken digits, cut by a line break", value: `${AADHAAR.slice(0, 8)}\n${AADHAAR.slice(8)}` },
  { kind: "aadhaar", how: "two spaces between groups", value: `${AADHAAR.slice(0, 4)}  ${AADHAAR.slice(4, 8)}  ${AADHAAR.slice(8)}` },
  { kind: "aadhaar", how: "a dot and a space", value: `${AADHAAR.slice(0, 4)}.${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}` },
  { kind: "phone", how: "an Indian mobile, a line break", value: "98765\n43210" },
  { kind: "phone", how: "an Indian mobile in 3-3-4, a line break", value: "987-654\n3210" },
  { kind: "phone", how: "an Indian mobile, two spaces", value: "98765  43210" },
  { kind: "phone", how: "+91, a line break in the number", value: "+91 98765\n43210" },
  { kind: "phone", how: "+91, a line break after the code", value: "+91\n98765 43210" },
  { kind: "phone", how: "91, a line break", value: "91 98765\n43210" },
  { kind: "phone", how: "+44, a line break", value: "+44 20 7946\n0958" },
  { kind: "phone", how: "+1, a line break after the area code", value: "+1 (415)\n555-0132" },
  { kind: "phone", how: "an Indian landline, a line break", value: "080-2345\n6789" },
];

/** A number with another one beside it: the value goes, its neighbour stays. The first four went through whole. */
export const BESIDE: readonly { kind: string; text: string; out: string }[] = [
  { kind: "card", text: "Card 4111 1111 1111 1111 12/27 was declined.", out: "Card <CARD_1> 12/27 was declined." },
  { kind: "card", text: "Card 4111111111111111 12/27 was declined.", out: "Card <CARD_1> 12/27 was declined." },
  { kind: "card", text: "Refund 2 of 12 4111 1111 1111 1111 please.", out: "Refund 2 of 12 <CARD_1> please." },
  { kind: "phone", text: "Call +44 20 7946 0958 2026 12 15 at noon.", out: "Call <PHONE_1> 2026 12 15 at noon." },
  { kind: "card", text: "Card 4111 1111\n1111 1111\n5 items, 2 returned.", out: "Card <CARD_1>\n5 items, 2 returned." },
  { kind: "card", text: "Card 4111 1111\n1111 1111 2026-12-15 10:30.", out: "Card <CARD_1> 2026-12-15 10:30." },
  { kind: "card", text: "Card:\n4111\n1111\n1111\n1111\n12 items.", out: "Card:\n<CARD_1>\n12 items." },
  { kind: "phone", text: "Call +91 98765 43210\n5 PM works.", out: "Call <PHONE_1>\n5 PM works." },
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
  // Next to the split numbers (15 Dec): columns, tables, logs and wrapped prose. Each row of the tables passes a checksum.
  "Amounts:\n98765\n43210\n70000",
  "Paid: 98765\n43210\n70000",
  "Orders:\n41111111\n11111111",
  "Region\tQ1\tQ2\tQ3\tQ4\n4111\t1111\t1111\t1111\n5500\t0000\t0000\t0004",
  "4111  1111  1111  1111  2207  3140",
  `${AADHAAR.slice(0, 4)}\t${AADHAAR.slice(4, 8)}\t${AADHAAR.slice(8)}\t7001\t7002`,
  "70000\t85000\t92000",
  "The range is 70000 - 85000.",
  "Order 4111 1111\n1111 1112 failed (the Luhn check again).",
  "took 4111 1111\n2026-12-15 10:30:00 started\n2026-12-15 10:31:00 done",
  "We have 98765. 43210 of them shipped.",
  "Call centre +91\nOpen 10 to 5",
];
