/**
 * Rules that judge a join after a mid-stream failover: does the seen text plus
 * the continuation read as one answer at the boundary? Used by
 * scripts/measure-joins.ts. Deliberately independent of the join cleaner
 * (src/stream/join-cleaner.ts), so the cleaner isn't marking its own work.
 *
 * - space: two words run together, or two spaces at the join;
 * - marker: a list marker opens the continuation while the seen text stops
 *   mid-sentence, or right after a list marker of its own;
 * - repeat: the continuation opens with the seen text's last word;
 * - preface: "Sure", "Certainly", "Continuing", "Here is";
 * - restart: a capitalised word right after an unfinished sentence. Acronyms,
 *   "I", and words already used in `context` (the prompt and the answer so
 *   far, which catches proper nouns like "India") don't count;
 * - empty: nothing came back.
 */

const MARKER = /^\s*(?:\d+[.)]|[-*•])\s+/;
const ENDS_SENTENCE = /[.!?:]["')\]]*$/;
const ENDS_WITH_MARKER = /(?:^|\n)\s*(?:\d+[.)]|[-*•])$/;

export function joinProblems(seen: string, continuation: string, context = ""): string[] {
  if (continuation.trim() === "") return ["empty"];
  const problems = new Set<string>();
  const afterMarker = ENDS_WITH_MARKER.test(seen);
  const midSentence = !ENDS_SENTENCE.test(seen) && !afterMarker;
  if (/[\p{L}\p{N}]$/u.test(seen) && /^[\p{L}\p{N}]/u.test(continuation)) problems.add("space");
  if ((/\s$/.test(seen) && /^[ \t]/.test(continuation)) || /^[ \t]{2,}\S/.test(continuation)) problems.add("space");
  if ((midSentence || afterMarker) && MARKER.test(continuation)) problems.add("marker");
  const lastWord = /([\p{L}\p{N}']+)[^\p{L}\p{N}']*$/u.exec(seen)?.[1];
  const firstWord = /^[^\p{L}\p{N}']*([\p{L}\p{N}']+)/u.exec(continuation)?.[1];
  if (lastWord !== undefined && firstWord !== undefined && lastWord.toLowerCase() === firstWord.toLowerCase()) problems.add("repeat");
  if (/^\s*(?:sure|certainly|of course|okay|continuing|here(?:'s| is))\b/i.test(continuation)) problems.add("preface");
  if (midSentence) {
    const word = /^\s*([A-Z][a-z]+)\b/.exec(continuation.replace(MARKER, " "))?.[1];
    if (word !== undefined && !new RegExp(`\\b${word}\\b`).test(context)) problems.add("restart");
  }
  return [...problems];
}
