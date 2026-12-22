"use client";
import { useSyncExternalStore } from "react";
import { MOTION_COOKIE } from "./motion-cookie";

/**
 * Motion: "system" follows the device's reduce-motion setting; "reduce" stops the console's own
 * animations whatever the device says (WCAG 2.2.2: the backdrop's signals and the status pings run
 * on their own for longer than five seconds, so there has to be a way to stop them).
 *
 * The choice is a cookie, so the server renders <html data-motion="reduce"> and nothing moves
 * before the page has loaded; no inline script is needed for it.
 */
export type Motion = "system" | "reduce";

const listeners = new Set<() => void>();

function read(): Motion {
  return document.documentElement.dataset.motion === "reduce" ? "reduce" : "system";
}

export function setMotion(next: Motion): void {
  const root = document.documentElement;
  if (next === "reduce") root.dataset.motion = "reduce";
  else delete root.dataset.motion;
  document.cookie =
    next === "reduce" ? `${MOTION_COOKIE}=reduce; path=/; max-age=31536000; samesite=lax` : `${MOTION_COOKIE}=; path=/; max-age=0; samesite=lax`;
  for (const listener of listeners) listener();
}

export function useMotion(): [Motion, (next: Motion) => void] {
  const motion = useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    read,
    () => "system" as Motion,
  );
  return [motion, setMotion];
}

/** True when nothing should animate: the console's setting, or the device's. For code that animates (charts). */
export function motionReduced(): boolean {
  return document.documentElement.dataset.motion === "reduce" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
