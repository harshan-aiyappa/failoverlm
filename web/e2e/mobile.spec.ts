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

test("the navigation opens as a sheet and every visible control is 44 px or more", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Show or hide the navigation" }).click();
  const nav = page.getByRole("dialog");
  await nav.getByRole("link", { name: "API keys" }).click();
  await expect(page).toHaveURL(/\/keys$/);
  await expect(page.getByRole("dialog")).toBeHidden();

  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main button, main [role=combobox], main input, header button")]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName, h: el.getBoundingClientRect().height }))
      .filter((el) => el.h < 44),
  );
  expect(small).toEqual([]);
});
