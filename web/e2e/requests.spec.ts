import { expect, test } from "@playwright/test";

test("request log: labelled fixtures, filtered and paged on the server, state in the URL", async ({ page }) => {
  await page.goto("/requests");
  await expect(page.getByText("Fixture · not live data").first()).toBeVisible();
  const table = page.getByRole("table", { name: "Attempts" });
  await expect(table.getByRole("row")).toHaveCount(26); // header + 25

  await page.getByRole("combobox", { name: "Outcome" }).click();
  // ux-20 (changed requirement): a failed attempt says "failed", as on Providers, not "broke".
  await page.getByRole("option", { name: "Failed" }).click();
  await expect(page).toHaveURL(/outcome=broken/);
  await expect(table.getByRole("row").nth(1)).toContainText("failed");
  for (const text of await table.locator("tbody tr").allInnerTexts()) expect(text).toContain("failed ·");

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=1/);
  await expect(page.getByText(/Page 2 of/)).toBeVisible();

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/outcome=/);
});
