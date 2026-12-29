import { expect, test, type Page } from "@playwright/test";

/**
 * Regression checks for the second review round (FAILOVERLM_E2E_QA_REPORT.md §20): the three reviews held
 * again on the fixed console. Each test names its finding (A11Y2-n, UX2-n, VIS2-n). The phone-width ones
 * are in mobile.spec.ts.
 */

async function settled(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

test("A11Y2-1: in forced colours every control's keyboard focus is a visible system-coloured outline", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await settled(page, "/playground");
  // Box-shadow rings vanish in forced colours; the outline must not.
  const controls = [page.getByRole("button", { name: "Search" }), page.locator("#pg-prompt"), page.getByRole("link", { name: "Overview" })];
  for (const control of controls) {
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      return { visible: el.matches(":focus-visible"), style: style.outlineStyle, width: style.outlineWidth };
    });
    expect(outline.visible).toBe(true);
    expect(outline.style).toBe("solid");
    expect(parseFloat(outline.width)).toBeGreaterThanOrEqual(2);
  }
  // At rest the sidebar items draw no outline (a transparent one is painted in forced colours).
  await page.locator("main h1").click();
  const rest = await page.locator('[data-slot="sidebar-menu-button"]').first().evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(rest).toBe("none");
});

test("A11Y2-5: in forced colours a pressed toggle looks different from the others", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await settled(page, "/");
  const range = page.getByRole("radiogroup", { name: "Time window" });
  const on = await range.locator('[data-state="on"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  const off = await range.locator('[data-state="off"]').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(on).not.toBe(off);
});

test("A11Y2-2: the palette's active option is the one highlighted, after opening, typing and clearing", async ({ page }) => {
  await settled(page, "/models");
  await page.locator("main h1").click();
  await page.keyboard.press("Control+k");
  const input = page.locator("[cmdk-input]");
  await expect(input).toBeVisible();
  const matches = () =>
    page.evaluate(() => {
      const id = document.querySelector("[cmdk-input]")?.getAttribute("aria-activedescendant");
      const highlighted = document.querySelector('[cmdk-item][aria-selected="true"]');
      return Boolean(id) && document.getElementById(id ?? "") === highlighted;
    });
  await expect.poll(matches).toBe(true);
  await page.keyboard.type("dark");
  await expect.poll(matches).toBe(true);
  await expect(page.locator('[cmdk-item][aria-selected="true"]')).toContainText("Dark theme");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  await expect.poll(matches).toBe(true);
  await expect(page.locator('[cmdk-item][aria-selected="true"]')).toContainText("Overview");
  // No separator role inside the listbox (axe aria-required-children).
  await expect(page.locator('[cmdk-list] [role="separator"]')).toHaveCount(0);
});

test("A11Y2-3: Clear filters leaves keyboard focus in the search box", async ({ page }) => {
  await settled(page, "/requests?q=fx_");
  const clear = page.getByRole("button", { name: "Clear filters" });
  await clear.focus();
  await page.keyboard.press("Enter");
  await expect(clear).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Search attempts" })).toBeFocused();
});

test("A11Y2-4: Break it keeps keyboard focus while it arms", async ({ page }) => {
  await settled(page, "/playground");
  const button = page.getByRole("button", { name: "Break it" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Armed: /)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Break it");
  // Leave the fake provider as the other tests expect it.
  await page.request.post("/api/local-stack/scenario", { data: { model: "primary", failMode: "none", failAfterTokens: 0 } });
});

test("UX2-1: the hero's chip and hint speak of the SLO, and say the chip judges this window only", async ({ page }) => {
  await settled(page, "/");
  const hero = page.locator("[data-slo-hero]");
  await expect(hero.locator("[data-verdict-chip]")).toHaveText(/^(Meets SLO|Below SLO|Nothing to judge)$/);
  await expect(hero).not.toContainText("Below target");
  if ((await hero.locator("[data-verdict-chip]").innerText()) !== "Nothing to judge") await expect(hero).toContainText("this chip judges this window only");
});

test("UX2-2: links between pages keep the picked time range", async ({ page }) => {
  await settled(page, "/?range=6h");
  await expect(page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Routing and failover" })).toHaveAttribute("href", "/routing?range=6h");
  await expect(page.getByRole("link", { name: "Failovers by route" })).toHaveAttribute("href", "/routing?range=6h");
  // Pages without a range don't get one.
  await expect(page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Models" })).toHaveAttribute("href", "/models");
  await page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Routing and failover" }).click();
  await expect(page).toHaveURL(/\/routing\?range=6h$/);
  await expect(page.getByRole("radio", { name: /^6h/ })).toHaveAttribute("data-state", "on");
});

test("UX2-3: the Budgets heading covers today's spend as well as the window's refusals", async ({ page }) => {
  await settled(page, "/budgets");
  await expect(page.getByRole("heading", { name: "Spend today, and refusals in the window" })).toBeVisible();
});

test("UX-4: the outcome rows switch between words and the gateway's own values", async ({ page }) => {
  await settled(page, "/");
  const rows = page.locator('[aria-label^="How requests ended"]');
  test.skip((await rows.count()) === 0, "no requests in the window to label");
  const words = await rows.locator("[data-mini-bar] > span").first().innerText();
  await page.getByRole("radio", { name: "Values" }).click();
  const values = await rows.locator("[data-mini-bar] > span").first().innerText();
  expect(values).not.toBe(words);
  expect(values).toMatch(/^[a-z_]+( · [a-z_]+)+$/);
  await page.getByRole("radio", { name: "Words" }).click();
  await expect(rows.locator("[data-mini-bar] > span").first()).toHaveText(words);
});

test("VIS2-1: a breadcrumb link centres its text in its box", async ({ page }) => {
  await settled(page, "/routing");
  // Inside the crumb row (a flex container) the link computes as "flex"; what matters is that it's a flex box that centres.
  const style = await page.locator('[data-slot="breadcrumb-link"]').first().evaluate((el) => [getComputedStyle(el).display, getComputedStyle(el).alignItems]);
  expect(style[0]).toMatch(/flex$/);
  expect(style[1]).toBe("center");
});

test("VIS2-3: a bar chart sits at the top of its card, not under empty space", async ({ page }) => {
  await settled(page, "/providers");
  const card = page.locator('[data-slot="card"]').filter({ has: page.getByText("Time to first token, p95", { exact: true }) });
  const gap = await card.evaluate((el) => {
    const content = el.querySelector('[data-slot="card-content"]') as HTMLElement;
    const header = content.previousElementSibling as HTMLElement;
    return content.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  });
  expect(gap).toBeLessThan(40);
});

test("BUG-23: the Settings sources table keeps its column widths when the status answers", async ({ page }) => {
  await settled(page, "/settings");
  await expect(page.getByRole("table", { name: "Data sources" })).toHaveCSS("table-layout", "fixed");
});

// ---------- batch 2: the P3 findings ----------

test("A11Y2-7: the range picker leaves room for its focus ring inside its scroller", async ({ page }) => {
  await settled(page, "/");
  const group = page.getByRole("radiogroup", { name: "Time window" });
  await group.locator('[data-state="on"]').focus();
  const room = await group.evaluate((el) => {
    const outer = el.getBoundingClientRect();
    const item = (el.querySelector('[data-state="on"]') as HTMLElement).getBoundingClientRect();
    return Math.min(item.top - outer.top, outer.bottom - item.bottom);
  });
  expect(room).toBeGreaterThanOrEqual(3);
});

test("A11Y2-8: a page change is announced", async ({ page }) => {
  await settled(page, "/requests");
  // Skipped on the pager's presence (its Next button), not on the status being checked.
  test.skip((await page.getByRole("button", { name: "Next page" }).count()) === 0, "one page of attempts: no pager");
  const status = page.getByRole("status").filter({ hasText: /^Page \d+ of \d+$/ });
  await expect(status).toHaveText(/^Page 1 of/);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(status).toHaveText(/^Page 2 of/);
});

test("A11Y2-9: the Revoke field says nothing while typing, and judges the value once left", async ({ page }) => {
  await settled(page, "/keys");
  const field = page.getByLabel("Key prefix or id");
  await field.fill("flm_live_Ab;");
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await expect(field).toHaveAttribute("placeholder", "e.g. flm_live_AbC12xYz");
  await field.blur();
  await expect(field).toHaveAttribute("aria-invalid", "true");
});

test("A11Y2-10 and VIS2-11: the playground's live region is there before the first run, and a run's row keeps the prompt's width", async ({ page }) => {
  await settled(page, "/playground");
  // In the page, empty, before anything is sent: a region that arrives already speaking is often not read.
  const region = page.locator('p.sr-only[aria-live="polite"]').first();
  await expect(region).toBeAttached();
  await expect(region).toHaveText("");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(region).toHaveText(/^(Sending to |Failover: |Answer complete\.|Failed\. )/);
  await expect(region).toHaveText(/^(Answer complete\.|Failed\. )/, { timeout: 45_000 });
  // The route sits under the prompt, not beside it.
  const row = page.getByRole("list").filter({ has: page.locator("button[aria-current]") }).locator("button").first();
  const [prompt, route] = await row.locator("span.min-w-0 > span").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  expect(route).toBeGreaterThan(prompt!);
});

test("UX2-4: the Usage spend tile names its window, without repeating that it isn't a bill", async ({ page }) => {
  await settled(page, "/usage");
  await expect(page.locator("main").getByText("in the last hour", { exact: true })).toBeVisible();
});

test("UX2-6, UX2-7 and UX2-8: Routing says why live numbers are missing, defines its two counters on screen, and labels bars by route and reason", async ({ page }) => {
  await settled(page, "/routing");
  await expect(page.locator("main").getByText("Failover:", { exact: true })).toBeVisible();
  await expect(page.locator("main").getByText("Fallback:", { exact: true })).toBeVisible();
  await expect(page.getByText("Mid-answer failovers by route and why", { exact: true })).toBeVisible();
  // The live label no longer repeats the visible sub-heading for screen readers.
  await expect(page.locator("main dt .sr-only").filter({ hasText: "in the window, from Prometheus" })).toHaveCount(0);

  await page.route("**/api/metrics/**", (route) => route.fulfill({ json: { state: "error", source: "prometheus", message: "connection refused (simulated)" } }));
  await settled(page, "/routing");
  await expect(page.getByText("No live numbers: Prometheus didn't answer (details below).").first()).toBeVisible();
});

test("UX2-9: table counters name what they count", async ({ page }) => {
  await settled(page, "/models");
  await expect(page.locator("main").getByText(/^\d+ models?$/)).toBeVisible();
});

test("VIS2-4: a chart card's pressed switch is a tint and an underline, not an inverted block", async ({ page }) => {
  await settled(page, "/providers");
  const pressed = page.locator('[aria-label$=": show as"] [data-state="on"]').first();
  const look = await pressed.evaluate((el) => {
    const style = getComputedStyle(el);
    return { shadow: style.boxShadow, bg: style.backgroundColor, ink: getComputedStyle(document.body).color };
  });
  expect(look.shadow).toContain("inset");
  expect(look.bg).not.toBe(look.ink);
});

test("VIS2-8: every chain on a page turns into a row at the same width, and a row's glyph sits on the boxes' midline", async ({ page }) => {
  await settled(page, "/routing");
  const from = await page.locator("ol[data-row-from]").evaluateAll((els) => els.map((el) => el.getAttribute("data-row-from")));
  expect(new Set(from).size).toBe(1);
  const offsets = await page.locator("ol[data-row-from]").evaluateAll((els) =>
    els.flatMap((ol) => {
      const glyph = ol.querySelector("li:nth-child(2) svg");
      const box = ol.querySelector("li:nth-child(2) [data-target]");
      if (!glyph || !box) return [];
      const g = glyph.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      // Only chains laid out as a row: the glyph is to the left of its box.
      if (g.right > b.left + 1) return [];
      return [Math.abs(g.top + g.height / 2 - (b.top + b.height / 2))];
    }),
  );
  test.skip(offsets.length === 0, "no chain is a row at this width");
  for (const offset of offsets) expect(offset).toBeLessThanOrEqual(2);
});

test("VIS2-9: the sticky header is opaque, so scrolled text doesn't show through", async ({ page }) => {
  await settled(page, "/playground");
  const bg = await page.locator("header.sticky").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toMatch(/\/\s*0?\.\d|rgba\(.*,\s*0?\.\d+\)/);
});

test("VIS2-12: a provider card alone on the last row takes the whole row", async ({ page }) => {
  await settled(page, "/providers");
  const cards = page.getByRole("list", { name: "Providers" }).locator(":scope > li");
  const n = await cards.count();
  test.skip(n % 2 === 0, "an even number of providers fills every row");
  const [list, last] = await Promise.all([page.getByRole("list", { name: "Providers" }).boundingBox(), cards.last().boundingBox()]);
  expect(Math.round(last!.width)).toBe(Math.round(list!.width));
});

test("MOT2-1: below xl the backdrop's tracks stay hidden, clear of the stacked header", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await settled(page, "/");
  await expect(page.locator("[data-tracks]")).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("[data-tracks]")).toBeVisible();
});

test("BUG-27: Disarm cancels an armed break, so the next answer comes back whole", async ({ page }) => {
  await settled(page, "/playground");
  await page.getByRole("button", { name: "Break it" }).click();
  await expect(page.getByText(/^Armed: /)).toBeVisible();
  await page.getByLabel("How it breaks").click();
  await page.getByRole("option", { name: "Don't break (disarm)" }).click();
  await page.getByRole("button", { name: "Disarm" }).click();
  await expect(page.getByText(/^Armed: /)).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Answer complete", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
  // Before the fix the fake queued the disarm behind the break, so this answer still broke.
  await expect(page.locator("main dt").filter({ hasText: /^Failovers$/ }).locator("xpath=following-sibling::dd")).toHaveText("0");
});

