/**
 * Collects items and hands them over at most once per animation frame. A stream can deliver dozens
 * of tokens between two frames; applying each one on arrival re-renders the answer for frames the
 * screen never shows. `flush` hands over what's waiting at once (call it before the run ends).
 */
export function frameBatcher<T>(
  apply: (batch: T[]) => void,
  schedule: (callback: () => void) => number = (callback) => requestAnimationFrame(callback),
  cancel: (frame: number) => void = (frame) => cancelAnimationFrame(frame),
) {
  let queue: T[] = [];
  let frame: number | null = null;
  const flush = () => {
    if (frame !== null) cancel(frame);
    frame = null;
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    apply(batch);
  };
  return {
    push(item: T) {
      queue.push(item);
      if (frame === null) frame = schedule(flush);
    },
    flush,
  };
}
