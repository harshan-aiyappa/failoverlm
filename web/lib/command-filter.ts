/**
 * The command palette's matching. cmdk's default is fuzzy over the label and keywords as one string: typing
 * "dark" matched "Routing and failover" by letters spread across words (d in "and", a and r in "failover",
 * k in the keyword "fallback") and ranked it first, so Enter opened Routing instead of switching to the dark
 * theme. Here every typed word has to start a word: in the item's label (ranked
 * first) or in its keywords (ranked after). A match inside a word still counts, ranked last.
 */
export function commandFilter(value: string, search: string, keywords: readonly string[] = []): number {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  const label = value.toLowerCase();
  const extra = keywords.join(" ").toLowerCase();
  let score = 1;
  for (const word of words) {
    if (startsAWord(label, word)) continue;
    if (startsAWord(extra, word)) score = Math.min(score, 0.6);
    else if (label.includes(word) || extra.includes(word)) score = Math.min(score, 0.3);
    else return 0;
  }
  return score;
}

function startsAWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(text.charAt(at - 1))) return true;
  }
  return false;
}
