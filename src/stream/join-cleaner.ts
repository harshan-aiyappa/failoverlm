/**
 * Cleans the join when another model continues an answer the caller has
 * already partly seen (mid-stream failover).
 *
 * Exercise 3 (S3). The spec is test/join-cleaner.test.ts; its cases are the
 * joins measured in docs/learn/04-mid-stream-failover.md. The clean-join rate
 * with the old pass-through placeholder is the "before" number in NUMBERS.md.
 *
 * Cheap text checks only: no model call, no dictionary. They fix what the
 * measured joins got wrong and flag what they can't fix.
 */

export type JoinResult =
  /** The text to send after `seen`: B's opening, cleaned. Can be "" if all of it repeated `seen`. */
  | { ok: true; text: string }
  /**
   * These cheap checks can't make the join clean. `text` is the best attempt;
   * the gateway shows it and logs the broken join (the route decides, later,
   * whether to show or restart).
   */
  | { ok: false; reason: "restarted_sentence"; text: string };

/** Not enough of the opening to decide yet: the gateway calls again with more. */
export type JoinWait = { wait: true };

/**
 * seen: the text the caller already has. It never ends in whitespace: the
 *   gateway holds back the unfinished last word, so a failover lands on a word
 *   boundary.
 * next: the continuing model's opening so far. The gateway calls again each
 *   time more arrives, until the cleaner decides (ADR 0003, checkpoint 1: text
 *   flows as soon as the cleaner can decide, not after a fixed buffer).
 * complete: true when `next` is all the cleaner will get: the opening reached
 *   64 characters, or the continuation ended. Then it must decide, never wait.
 *   While false, return { wait: true } if more text could change the answer
 *   (a preface or a repeat still being written); decide as soon as it can't.
 *
 * The checks, in the order the spec expects them:
 * 1. Strip a preface ("Sure, here's the rest:", "Continuing:").
 * 2. Drop words that repeat the end of `seen` (an overlap of two words or more).
 * 3. Drop a list marker ("2.", "-", "*") that opens `next` while `seen` stops
 *    mid-sentence, or right after a list marker of its own ("2." is a list
 *    marker, not a sentence end).
 * 4. Fix the whitespace at the join: one space between two words, none before
 *    punctuation, line breaks kept.
 * 5. Flag a restarted sentence: `seen` stops mid-sentence and `next` opens with
 *    a capitalised word ("When", "By"); acronyms like "API" and the word "I" are fine.
 */
export function cleanJoin(seen: string, next: string): JoinResult;
export function cleanJoin(seen: string, next: string, complete: boolean): JoinResult | JoinWait;
export function cleanJoin(seen: string, next: string, complete = true): JoinResult | JoinWait {
  if (!complete && couldStillChange(seen, next)) return { wait: true };

  let text = stripPreface(next);
  text = dropRepeat(seen, text);
  if (midSentence(seen) || endsWithMarker(seen)) text = text.replace(LIST_MARKER, "");
  text = fixSpace(text);

  if (midSentence(seen) && !endsWithMarker(seen) && opensWithRestart(text)) {
    return { ok: false, reason: "restarted_sentence", text };
  }
  return { ok: true, text };
}

/** What a model writes before carrying on. Matched in lower case, with straight apostrophes. */
const PREFACES = ["sure, here's the rest:", "sure, here is the rest:", "here's the rest:", "here is the rest:", "continuing:"];
/** A list marker opening the text, the line breaks and spaces around it included: "2. ", "\n- ", "* ". */
const LIST_MARKER = /^\s*(?:\d+[.)]|[-*•])[ \t]+/;
/** How many words at the end of `seen` are compared with the opening. */
const MAX_REPEAT_WORDS = 8;

/** For matching only: lower case, curly apostrophes straightened (same length, so slices still line up). */
const normalise = (text: string) => text.toLowerCase().replaceAll("’", "'");

/** `seen` stops mid-sentence: its last character, past closing quotes and brackets, isn't . ! ? : or … */
function midSentence(seen: string): boolean {
  const end = seen.replace(/[\s"'’”)\]]+$/, "");
  return end !== "" && !/[.!?:…]$/.test(end);
}

/** `seen` ends with a list marker of its own on a new line ("…\n2."): what follows is that item, not a new sentence. */
function endsWithMarker(seen: string): boolean {
  return /(?:^|\n)[ \t]*(?:\d+[.)]|[-*•])$/.test(seen);
}

/** The end of `seen` as words, the last `count` of them joined by single spaces. */
function tail(seen: string, count: number): string {
  return seen.trim().split(/\s+/).slice(-count).join(" ");
}

/** Strips a preface such as "Sure, here's the rest:" from the start. */
function stripPreface(text: string): string {
  const start = text.replace(/^\s+/, "");
  const preface = PREFACES.find((candidate) => normalise(start).startsWith(candidate));
  return preface === undefined ? text : start.slice(preface.length);
}

/** Drops an opening that repeats the last two or more words of `seen`; the longest repeat wins. */
function dropRepeat(seen: string, text: string): string {
  const start = text.replace(/^\s+/, "");
  const words = seen.trim().split(/\s+/).length;
  for (let count = Math.min(MAX_REPEAT_WORDS, words); count >= 2; count--) {
    const repeat = tail(seen, count);
    // A whole-word match only: "the health" repeats in "the health of", not in "the healthy".
    if (start.startsWith(repeat) && !/^[\p{L}\p{N}]/u.test(start.slice(repeat.length))) return start.slice(repeat.length);
  }
  return text;
}

/**
 * One space between two words, none before punctuation, line breaks kept.
 * `seen` never ends in whitespace (the hold-back), so only the opening is looked at.
 */
function fixSpace(text: string): string {
  if (/^\r?\n/.test(text)) return text;
  const rest = text.replace(/^[ \t]+/, "");
  return /^[\p{L}\p{N}]/u.test(rest) ? ` ${rest}` : rest;
}

/** The opening starts a new sentence: a capitalised word that isn't "I" or an acronym ("API", "API's"). */
function opensWithRestart(text: string): boolean {
  const word = /^\s*([\p{L}\p{N}'’]+)/u.exec(text)?.[1];
  if (word === undefined || !/^\p{Lu}/u.test(word)) return false;
  if (/^I(?:['’](?:m|d|ve|ll))?$/.test(word)) return false;
  const bare = word.replace(/['’]s$/, "");
  return !(bare.length >= 2 && bare === bare.toUpperCase());
}

/**
 * Before the opening is complete: could more text change the answer? Only while
 * it could still become a preface, a repeat, a list marker, or a capitalised
 * first word that might be an acronym ("A" could be "API" or "After").
 */
function couldStillChange(seen: string, next: string): boolean {
  const start = next.replace(/^\s+/, "");
  if (start === "") return true;
  if (PREFACES.some((preface) => preface.startsWith(normalise(start)))) return true;
  const words = seen.trim().split(/\s+/).length;
  for (let count = 2; count <= Math.min(MAX_REPEAT_WORDS, words); count++) {
    if (tail(seen, count).startsWith(start)) return true;
  }
  const openSentence = midSentence(seen) || endsWithMarker(seen);
  if (openSentence && /^(?:\d+[.)]?|[-*•])$/.test(start)) return true;
  return midSentence(seen) && !endsWithMarker(seen) && /^\p{Lu}[\p{L}\p{N}'’]*$/u.test(start);
}
