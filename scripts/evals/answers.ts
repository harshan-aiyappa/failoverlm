/**
 * Exact-answer scoring for the difficulty eval set (v1.1, slice D0): no judge,
 * only a number read from the answer and compared.
 */

/** The instruction appended to every maths and helpdesk task, so the answer can be read without a judge. */
export const ANSWER_INSTRUCTION = 'Work it out, then end with one line of the form "Answer: <number>", with no units.';

export interface ReadAnswer {
  /** The number read, or undefined when the text has none. */
  value: number | undefined;
  /** True when it came from an "Answer:" line; false when it fell back to the last number in the text. */
  followedFormat: boolean;
}

// A number as people write it: an optional minus, digits with optional thousands commas, optional decimals.
const NUMBER = /-?\d[\d,]*(?:\.\d+)?/g;

function toNumber(raw: string): number | undefined {
  const value = Number(raw.replaceAll(",", ""));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Reads the answer: the first number on the last "Answer:" line, else the last
 * number anywhere (models don't always keep the format, and the report counts
 * how often they didn't). Currency signs, units and Markdown bold are ignored.
 */
export function readAnswer(text: string): ReadAnswer {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /answer\s*[:：]\s*(.*)$/i.exec((lines[i] ?? "").replaceAll("*", ""));
    if (match === null) continue;
    const first = (match[1] ?? "").match(NUMBER)?.[0];
    if (first !== undefined) return { value: toNumber(first), followedFormat: true };
  }
  const all = text.match(NUMBER);
  const last = all?.[all.length - 1];
  return { value: last === undefined ? undefined : toNumber(last), followedFormat: false };
}

/** Two answers are the same when they agree to two decimal places (1037.5 and 1037.50 match). */
export function sameNumber(a: number | undefined, b: number): boolean {
  return a !== undefined && Math.abs(a - b) < 0.005;
}

/** GSM8K's reference answers end with "#### <number>". */
export function gsm8kAnswer(solution: string): number {
  const match = /####\s*(-?[\d,]+(?:\.\d+)?)\s*$/.exec(solution.trim());
  const value = match?.[1] === undefined ? undefined : toNumber(match[1]);
  if (value === undefined) throw new Error(`no "####" answer in: ${solution.slice(-60)}`);
  return value;
}
