import { expect, test } from "@playwright/test";
import { PAGES } from "./pages";

test("at 360 px no page scrolls sideways", async ({ page }) => {
  for (const [path, heading] of PAGES) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} overflows by ${overflow}px`).toBe(0);
  }
});

test("the navigation opens as a sheet, and every visible control on every page is at least 44 × 44 px", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Show or hide the navigation" }).click();
  const nav = page.getByRole("dialog");
  await nav.getByRole("link", { name: "API keys" }).click();
  await expect(page).toHaveURL(/\/keys$/);
  await expect(page.getByRole("dialog")).toBeHidden();

  const small: string[] = [];
  for (const [path, heading] of PAGES) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState("networkidle");
    small.push(
      ...(await page.evaluate((at) =>
        [...document.querySelectorAll<HTMLElement>("main button, main [role=combobox], main input, header button, header a")]
          .filter((el) => el.offsetParent !== null)
          .map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName, box: el.getBoundingClientRect() }))
          .filter(({ box }) => box.height < 44 || box.width < 44)
          .map(({ name, box }) => `${at}: ${name} ${Math.round(box.width)}×${Math.round(box.height)}`),
      path)),
    );
  }
  expect(small).toEqual([]);
});

// Second review round (QA report §20).
test("A11Y2-6: theme menu items, Overview's links and the sheet's home link are at least 44 px tall", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  for (const name of ["Routing and failover", "Failovers by route"]) {
    const box = await page.locator("main").getByRole("link", { name, exact: true }).boundingBox();
    expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole("button", { name: /theme/i }).click();
  for (const item of await page.getByRole("menuitemradio").all()) expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show or hide the navigation" }).click();
  const home = await page.getByRole("dialog").getByRole("link").first().boundingBox();
  expect(home?.height ?? 0).toBeGreaterThanOrEqual(44);
});

test("VIS2-2: on a short phone the sheet shows that its list scrolls, and the status card scrolls with the links", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto("/");
  await page.getByRole("button", { name: "Show or hide the navigation" }).click();
  const sheet = page.getByRole("dialog");
  // More links below the fold: a fade says so before anyone scrolls.
  await expect(sheet.locator("[data-more-below]")).toBeVisible();
  const status = sheet.getByRole("region", { name: "Data sources" });
  const before = (await status.boundingBox())!.y;
  const settings = sheet.getByRole("link", { name: "Settings" });
  await settings.scrollIntoViewIfNeeded();
  // The status card is part of the scrolling list, not pinned over its end.
  expect((await status.boundingBox())!.y).toBeLessThan(before);
  const box = (await settings.boundingBox())!;
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.textContent?.trim(), [box.x + box.width / 2, box.y + box.height / 2] as const);
  expect(hit).toBe("Settings");
  await status.scrollIntoViewIfNeeded();
  await expect(sheet.locator("[data-more-below]")).toHaveCount(0);
});

test("UX2 #10: on a phone the Models table shows the prices on screen", async ({ page }) => {
  await page.goto("/models");
  await page.waitForLoadState("networkidle");
  const edges = await page.evaluate(() =>
    [...document.querySelectorAll("td")].filter((td) => /\$\d/.test(td.textContent ?? "") && getComputedStyle(td).display !== "none").map((td) => td.getBoundingClientRect().right),
  );
  expect(edges.length).toBeGreaterThan(0);
  for (const right of edges) expect(right).toBeLessThanOrEqual(360);
});
