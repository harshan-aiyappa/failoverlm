import type { Page } from "@playwright/test";

/**
 * In-page colour helpers for the contrast checks: a CSS colour (oklch included) read back as sRGB
 * through a 1×1 canvas, alpha composited over what's behind it, and the WCAG contrast ratio.
 * Installed with page.addInitScript before the page loads.
 */
export function installColourHelpers(): void {
  type Rgba = [number, number, number, number];
  const w = window as unknown as Record<string, unknown>;
  const rgba = (css: string): Rgba => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a]: Rgba, [r2, g2, b2]: Rgba): Rgba => [r * a + r2 * (1 - a), g * a + g2 * (1 - a), b * a + b2 * (1 - a), 1];
  const background = (el: Element): Rgba => {
    const layers: Rgba[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const colour = rgba(getComputedStyle(node).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] >= 1) break;
    }
    let result = rgba(getComputedStyle(document.body).backgroundColor);
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  };
  const luminance = ([r, g, b]: Rgba) => {
    const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a: Rgba, b: Rgba) => {
    const hi = Math.max(luminance(a), luminance(b));
    const lo = Math.min(luminance(a), luminance(b));
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  };
  w.__colour = {
    /** Contrast between two elements' painted backgrounds (a selected item against an unselected one). */
    backgrounds: (a: Element, b: Element) => contrast(background(a), background(b)),
    /** Contrast of an element's text against its painted background. */
    text: (el: Element) => {
      const bg = background(el);
      return contrast(over(rgba(getComputedStyle(el).color), bg), bg);
    },
    /** A pressed state drawn as an inset underline (box-shadow): the line's contrast against the element's own background. */
    underline: (el: Element) => {
      const shadow = getComputedStyle(el).boxShadow.split(/,(?![^(]*\))/).find((part) => part.includes("inset"));
      const colour = shadow?.trim().match(/^([a-z-]+\([^)]*\)|#[0-9a-f]+)/i)?.[1];
      if (colour === undefined) return 0;
      const bg = background(el);
      return contrast(over(rgba(colour), bg), bg);
    },
    /** The focus outline: its alpha, and its contrast against the background around the element. */
    outline: (el: Element) => {
      const cs = getComputedStyle(el);
      const colour = rgba(cs.outlineColor);
      const bg = background(el.parentElement ?? el);
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), alpha: colour[3], contrast: contrast(over(colour, bg), bg) };
    },
  };
}

/** Sums layout shifts (CLS) from the first paint on; read with readLayoutShift. */
export function installLayoutShiftObserver(): void {
  const w = window as unknown as { __cls: number };
  w.__cls = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!entry.hadRecentInput) w.__cls += entry.value;
  }).observe({ type: "layout-shift", buffered: true });
}

export async function readLayoutShift(page: Page): Promise<number> {
  return Math.round((await page.evaluate(() => (window as unknown as { __cls: number }).__cls)) * 1000) / 1000;
}
