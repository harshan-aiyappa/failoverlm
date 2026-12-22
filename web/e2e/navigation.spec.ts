import { expect, test } from "@playwright/test";

test("the sidebar marks the current page and navigates", async ({ page }) => {
  await page.goto("/");
  const sidebar = page.locator('[data-slot="sidebar"]');
  await sidebar.getByRole("link", { name: "Usage and costs" }).click();
  await expect(page).toHaveURL(/\/usage$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Usage and costs");
  await expect(sidebar.getByRole("link", { name: "Usage and costs" })).toHaveAttribute("data-active", "true");
  await expect(sidebar.getByRole("link", { name: "Overview", exact: true })).not.toHaveAttribute("data-active");
});

test("the command palette opens by shortcut and by button, filters, moves by keyboard, selects and closes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  // The shortcut is bound once the page has hydrated; a person can't press it sooner than that either.
  await page.waitForLoadState("networkidle");

  // Ctrl+K opens it with the search box focused, and the page behind stays up.
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  const input = dialog.getByPlaceholder("Go to, switch, copy…");
  await expect(input).toBeFocused();
  // The modal hides the page from the accessibility tree while it's open, so check the DOM: still rendered.
  await expect(page.locator("main h1")).toHaveText("Overview");

  // Typing filters; the arrow keys move the selection; Enter runs it.
  const options = dialog.getByRole("option");
  const all = await options.count();
  await input.fill("dark");
  await expect(options.first()).toContainText("Dark theme");
  expect(await options.count()).toBeLessThan(all);
  const selected = dialog.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toContainText("Dark theme");
  await input.fill("theme");
  await expect(selected).toHaveCount(1);
  const first = (await selected.textContent()) ?? "";
  await page.keyboard.press("ArrowDown");
  await expect(selected).not.toHaveText(first);
  await page.keyboard.press("ArrowUp");
  await expect(selected).toHaveText(first);
  await input.fill("dark");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator("html")).toHaveClass(/dark/);

  // The Search button opens it too; Escape closes it and gives focus back to the button.
  // The header isn't a banner landmark yet (it sits inside the sidebar's <main>), so find it by element.
  const search = page.locator("header").getByRole("button", { name: /^Search/ });
  await search.click();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(search).toBeFocused();

  // Choosing a page goes there.
  await page.keyboard.press("Control+k");
  await input.fill("budgets");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/budgets$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Budgets and limits");
  expect(errors).toEqual([]);
});

test("the theme switches and stays", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("radio", { name: "Light" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("the range picker keeps its choice in the URL", async ({ page }) => {
  await page.goto("/usage");
  await page.getByRole("radio", { name: "6h" }).click();
  await expect(page).toHaveURL(/range=6h/);
  await page.reload();
  await expect(page.getByRole("radio", { name: "6h" })).toHaveAttribute("aria-checked", "true");
});

test("an unknown address shows a 404 inside the console", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  await expect(page).toHaveTitle("Page not found · FailoverLM");
  await page.getByRole("link", { name: "Go to Overview" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview");
  await expect(page).toHaveTitle("Overview · FailoverLM");
});
