import { expect, test, type Locator, type Page } from "@playwright/test";
import { installColourHelpers, installLayoutShiftObserver, readLayoutShift } from "./helpers";
import { PAGES } from "./pages";

/**
 * Regression checks for the thirteen P1 findings of the V1.1 review (FAILOVERLM_E2E_QA_REPORT.md §16).
 * Each test names its finding. Thresholds are WCAG 2.2 AA (3:1 for states and focus, 4.5:1 for text)
 * and Core Web Vitals' "good" layout shift (under 0.1).
 */

interface Colour {
  backgrounds: (a: Element, b: Element) => number;
  text: (el: Element) => number;
  underline: (el: Element) => number;
  outline: (el: Element) => { style: string; width: number; alpha: number; contrast: number };
}
// Inside page.evaluate callbacks (they run in the browser): the helpers installColourHelpers put on window.
type ColourWindow = { __colour: Colour };

async function settled(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/** Contrast between a toggle group's pressed item and an unpressed one. */
async function onOffContrast(group: Locator): Promise<number> {
  const on = group.locator('[data-slot="toggle-group-item"][data-state="on"]').first();
  const off = group.locator('[data-slot="toggle-group-item"][data-state="off"]').first();
  const [a, b] = [await on.elementHandle(), await off.elementHandle()];
  return group.page().evaluate(([x, y]) => (window as unknown as ColourWindow).__colour.backgrounds(x as Element, y as Element), [a, b]);
}

test.describe("labels and honest data", () => {
  test("P1-1: failovers and fallbacks are named and explained apart, on Overview and Routing", async ({ page }) => {
    await settled(page, "/");
    const main = page.locator("#main");
    await expect(main.getByText("Mid-answer failovers", { exact: true })).toBeVisible();
    await expect(main.getByText("Fallbacks", { exact: true })).toBeVisible();
    await expect(main.getByText(/One answer can fail over more than once/)).toBeVisible();
    // VIS2-10: Overview's tile gives the short form; Routing has the whole definition, on screen (UX2-7).
    await expect(main.getByText(/the first target couldn.t answer, so a later one did/)).toBeVisible();
    await expect(main.getByText("From a fallback", { exact: true })).toHaveCount(0);

    await settled(page, "/routing");
    await expect(main.getByText("Mid-answer failovers").first()).toBeVisible();
    await expect(main.getByText("Fallbacks").first()).toBeVisible();
    await expect(main.locator("p").filter({ has: page.getByText("Fallback:", { exact: true }) })).toContainText("a later one answered from the start");
    await expect(main.getByText("From a fallback", { exact: true })).toHaveCount(0);
  });

  test("P1-3: the rate-limit panel gives the list command instead of pointing at the fixture key list", async ({ page }) => {
    await settled(page, "/budgets");
    const panel = page.locator('[data-slot="card"]', { has: page.getByText("Rate limits", { exact: true }) });
    await expect(panel.getByLabel("Command to list keys and their limits")).toHaveText(/npm run keys -- list$/);
    await expect(panel.getByText(/can.t show them/)).toBeVisible();
    await expect(panel.getByRole("link", { name: "API keys" })).toHaveCount(0);
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`contrast, ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test.beforeEach(async ({ page }) => page.addInitScript(installColourHelpers));

    test("P1-4: a pressed toggle stands out from an unpressed one by at least 3:1", async ({ page }) => {
      await settled(page, "/");
      expect(await onOffContrast(page.getByRole("radiogroup", { name: "Time window" }))).toBeGreaterThanOrEqual(3);
      // VIS2-4: a chart card's switch shows its pressed state with a 2 px underline over a light tint, so
      // the underline is what must reach 3:1 (WCAG 1.4.11), not the tint.
      const pressed = page.getByRole("radiogroup", { name: /show as$/ }).first().locator('[data-state="on"]');
      expect(await pressed.evaluate((el) => (window as unknown as ColourWindow).__colour.underline(el))).toBeGreaterThanOrEqual(3);
      await settled(page, "/settings");
      await expect(page.getByRole("radiogroup", { name: "Theme" }).locator('[data-state="on"]')).toHaveCount(1);
      expect(await onOffContrast(page.getByRole("radiogroup", { name: "Theme" }))).toBeGreaterThanOrEqual(3);
      expect(await onOffContrast(page.getByRole("radiogroup", { name: "Motion" }))).toBeGreaterThanOrEqual(3);
    });

    test("P1-5: empty-state text sits on an opaque chip, at least 4.5:1", async ({ page }) => {
      await settled(page, "/playground");
      const chip = page.getByText("Send a message to see the answer stream here.").locator("..");
      const ratio = await chip.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, text: (window as unknown as ColourWindow).__colour.text(el) }));
      expect(ratio.bg).not.toMatch(/rgba\(.*, 0\)|transparent/);
      expect(ratio.text).toBeGreaterThanOrEqual(4.5);
    });

    test("P1-10: keyboard focus on a plain link is a solid outline at full strength, at least 3:1", async ({ page }) => {
      await settled(page, "/");
      const link = page.locator("#main").getByRole("link", { name: "Routing and failover" });
      await page.keyboard.press("Tab");
      await link.focus();
      const outline = await link.evaluate((el) => (window as unknown as ColourWindow).__colour.outline(el));
      expect(outline.style).toBe("solid");
      expect(outline.width).toBeGreaterThanOrEqual(2);
      expect(outline.alpha).toBe(1);
      expect(outline.contrast).toBeGreaterThanOrEqual(3);
    });

    test("P1-11: the streaming badge's text is at least 4.5:1", async ({ page }) => {
      await settled(page, "/playground");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const answer = page.locator('[data-slot="card"]', { has: page.getByRole("heading", { name: "Answer", exact: true }) });
      const badge = answer.locator('[data-slot="badge"]', { hasText: "streaming" });
      await expect(badge).toBeVisible();
      expect(await badge.evaluate((el) => (window as unknown as ColourWindow).__colour.text(el))).toBeGreaterThanOrEqual(4.5);
      await page.getByRole("button", { name: "Stop", exact: true }).click();
    });
  });
}

test.describe("layout", () => {
  test("P1-6: at 1280 px the request log's table fits: nothing is cut off", async ({ page }) => {
    await settled(page, "/requests");
    const table = page.getByRole("table", { name: "Attempts" });
    await expect(table).toBeVisible();
    const hidden = await table.evaluate((el) => {
      const box = el.parentElement as HTMLElement;
      return box.scrollWidth - box.clientWidth;
    });
    expect(hidden).toBe(0);
    await expect(table.getByRole("columnheader", { name: "Cost" })).toHaveClass(/text-right/);
  });

  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("P1-7: after Send, the answer is on screen", async ({ page }) => {
      await settled(page, "/playground");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const answer = page.locator('[data-slot="card"]', { has: page.getByRole("heading", { name: "Answer", exact: true }) });
      await expect(answer).toBeInViewport({ ratio: 0.3 });
      await page.getByRole("button", { name: "Stop", exact: true }).click();
    });

    test("P1-8: closing the navigation sheet returns focus: Escape to the menu button, a link to the page", async ({ page }) => {
      await settled(page, "/");
      const menu = page.getByRole("button", { name: "Show or hide the navigation" });
      await menu.click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(menu).toBeFocused();

      await menu.click();
      await page.getByRole("dialog").getByRole("link", { name: "Usage and costs" }).click();
      await expect(page).toHaveURL(/\/usage$/);
      await expect(page.locator("#main")).toBeFocused();
    });
  });
});

test("P1-9: each chart's accessible name is written from its data, not generated by the chart library", async ({ page }) => {
  const names: string[] = [];
  for (const path of ["/", "/providers", "/routing", "/usage"]) {
    await settled(page, path);
    names.push(...(await page.locator('#main [role="img"]').evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""))));
  }
  // Which charts have data depends on the traffic in the window; the local stack always has some.
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) {
    expect(name).toMatch(/: (line chart, \d+ lines?\. Latest: |bar chart, \d+ bars?, largest first: |no data in this window\.)/);
    expect(name).not.toMatch(/This is a chart|data is as follows/i);
  }
});

test("P1-12: Reduce motion stops every endless animation, and stays chosen after a reload", async ({ page }) => {
  const endless = () =>
    page.evaluate(
      () => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity).length,
    );
  await settled(page, "/");
  expect(await endless()).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Theme and motion" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Reduce motion" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  expect(await endless()).toBe(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  expect(await endless()).toBe(0);

  await settled(page, "/settings");
  await expect(page.getByRole("radio", { name: "Reduced" })).toBeChecked();
  await page.getByRole("radio", { name: "As the system" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-motion", "reduce");
  expect(await endless()).toBeGreaterThan(0);
});

for (const [label, size] of [
  ["1280", { width: 1280, height: 900 }],
  ["390", { width: 390, height: 844 }],
] as const) {
  test.describe(`P1-13: layout shift at ${label} px`, () => {
    test.use({ viewport: size, hasTouch: size.width < 800 });

    test("every page loads without a layout shift of 0.1 or more", async ({ page }) => {
      await page.addInitScript(installLayoutShiftObserver);
      const shifts: string[] = [];
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(500);
        const cls = await readLayoutShift(page);
        if (cls >= 0.1) shifts.push(`${path}: ${cls}`);
      }
      expect(shifts).toEqual([]);
    });
  });
}

test("CSP: every page sends a nonce-based policy, and loading it reports no violation", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __violations: string[] };
    w.__violations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const problems: string[] = [];
  for (const [path, heading] of PAGES) {
    const response = await page.goto(path);
    const csp = response?.headers()["content-security-policy"] ?? "";
    const scripts = csp.split("; ").find((d) => d.startsWith("script-src ")) ?? "";
    if (!/'nonce-[A-Za-z0-9+/=]+'/.test(scripts) || scripts.includes("unsafe-inline") || !csp.includes("frame-ancestors 'none'")) problems.push(`${path}: policy ${csp}`);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
    if (violations.length > 0) problems.push(`${path}: ${violations.join(", ")}`);
  }
  expect(problems).toEqual([]);
});
