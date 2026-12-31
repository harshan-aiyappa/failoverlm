/**
 * Holds back the unfinished last word of an answer, so that if the provider
 * dies, what the caller has seen ends on a word boundary and the next provider
 * continues from a whole word (design note 4: prefill at a word boundary joined
 * cleanly 6 of 6 times; mid-word, 1 of 2).
 *
 * Text goes out up to the last whitespace; the whitespace and the word after it
 * wait for the next piece. The cost is about one token of delay. Scripts
 * written without spaces (Chinese, Japanese, Thai) would hold everything, so
 * past `maxHeldChars` the held text goes out anyway and a failover there may
 * land mid-word.
 */

export interface HoldBack {
  /** Adds answer text; returns the part that can go to the caller now (possibly ""). */
  push(text: string): string;
  /** At a clean end: everything still held. */
  flush(): string;
  /** What is held right now: dropped if the provider dies. */
  held(): string;
}

export const DEFAULT_MAX_HELD_CHARS = 48;

/**
 * Holds nothing back. For a streamed answer that no other target could carry
 * on (checkpoint 1): there, holding back the last word only delays the first
 * one the caller sees, by one or two token gaps (Stop 6: about 96 ms p50 on
 * local mistral).
 */
export function createPassThrough(): HoldBack {
  return { push: (text) => text, flush: () => "", held: () => "" };
}

export function createHoldBack(maxHeldChars = DEFAULT_MAX_HELD_CHARS): HoldBack {
  let held = "";
  return {
    push(text) {
      held += text;
      // The last run of whitespace and whatever follows it: that stays.
      const tail = /\s+\S*$/.exec(held);
      if (tail === null) {
        if (held.length <= maxHeldChars) return "";
        const out = held;
        held = "";
        return out;
      }
      const out = held.slice(0, tail.index);
      held = held.slice(tail.index);
      if (held.length > maxHeldChars) {
        const all = out + held;
        held = "";
        return all;
      }
      return out;
    },
    flush() {
      const out = held;
      held = "";
      return out;
    },
    held: () => held,
  };
}
