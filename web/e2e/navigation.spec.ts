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

test("the command palette opens with Ctrl+K and goes to a page", async ({ page }) => {
  await page.goto("/");
  // The shortcut is bound once the page has hydrated; a person can't press it sooner than that either.
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder("Go to, switch, copy…");
  await expect(input).toBeFocused();
  await input.fill("budgets");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/budgets$/);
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
});
