import { expect, test } from "@playwright/test";

test("a broken answer fails over through the real gateway, and the page shows where", async ({ page }) => {
  await page.goto("/playground");
  // The form is in the server's HTML; let React take the page over before typing into it.
  await page.waitForLoadState("networkidle");
  await page.getByLabel("How it breaks").click();
  await page.getByRole("option", { name: "Drop the connection" }).click();
  await page.getByLabel("After tokens").fill("8");
  await page.getByRole("button", { name: "Break it" }).click();
  await expect(page.locator("main").getByText(/Armed: primary.s next answer will drop the connection after 8 tokens/)).toBeVisible();

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Answer complete", { exact: true })).toBeVisible({ timeout: 45_000 });

  await expect(page.getByText(/→ fake\/backup/)).toBeVisible();
  // ux-20: the method in the same words as the route chain ("continues the text").
  await expect(page.getByText(/the connection dropped; the next model continued the text, after/)).toBeVisible();
  // visual-8: the hand-over lands where the reader is looking: a chip in the failover colour draws in,
  // with the switch mark from the route chain and the model that carried on.
  const chip = page.locator("main [data-handover]");
  await expect(chip).toContainText("backup");
  await expect(chip).toHaveCSS("animation-name", "draw-in");
  await expect(chip.locator("svg")).toBeVisible();
  await expect(page.getByText(/Failovers\s*1/)).toBeVisible();
});

test("stop ends a stream part way", async ({ page }) => {
  await page.goto("/playground");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // exact: the history row for this run is a button too, and its name is the prompt, which can contain "stop".
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Stopped here", { exact: true })).toBeVisible();
});

test("a tiered route says which tier answered: a short question goes fast, a multi-step one strong", async ({ page }) => {
  await page.goto("/playground");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Route", { exact: true }).click();
  await page.getByRole("option", { name: "helpdesk" }).click();

  await page.getByLabel("Message", { exact: true }).fill("How do I reset my password?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Answer complete", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/Tier\s*fast · relay-instruction/)).toBeVisible();

  await page
    .getByLabel("Message", { exact: true })
    .fill("An invoice of 1200 has 18% tax, then a 250 credit, then it is split over 3 months. First compute the tax, then subtract the credit, then divide. What is each month?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Tier\s*strong · relay$/)).toBeVisible({ timeout: 45_000 });
});
