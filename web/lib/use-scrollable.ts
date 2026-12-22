"use client";
import { useEffect, useState } from "react";

/**
 * Whether an element's content overflows it, so the element scrolls. A region that scrolls must be
 * reachable by keyboard (WCAG 2.1.1), so callers make it focusable only then: a table that fits adds no
 * tab stop. Returns a callback ref, so it also works on an element that mounts later (a chart's table view).
 */
export function useScrollable<T extends HTMLElement>(): [(node: T | null) => void, boolean] {
  const [node, setNode] = useState<T | null>(null);
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    if (node === null) return;
    const measure = () => setScrollable(node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, scrollable];
}
