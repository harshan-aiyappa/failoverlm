import { expect, test } from "@playwright/test";

test("the key builder writes a safely quoted command and copies it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/keys");
  await page.getByLabel("Tenant").fill("Acme");
  await page.getByLabel("Tenant").blur();
  await expect(page.getByText(/Lower-case letters/).first()).toBeVisible();

  await page.getByLabel("Tenant").fill("acme");
  await page.getByLabel("Requests a minute").fill("60");
  await page.getByLabel("Label").fill("it's ours; rm -rf ~");
  const command = page.getByLabel("Command to make the key");
  await expect(command).toHaveText(/npm run keys -- create --tenant acme --rate 60 --label 'it'\\''s ours; rm -rf ~'/);

  await page.getByRole("button", { name: "Copy" }).first().click();
  await expect(page.getByText("Copied").first()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("--tenant acme");
});

test("revoke from the table fills the revoke command", async ({ page }) => {
  await page.goto("/keys");
  const revoke = page.getByRole("button", { name: /^Revoke flm_live_fx/ }).first();
  const label = (await revoke.getAttribute("aria-label")) ?? "";
  await revoke.click();
  const prefix = label.replace("Revoke ", "");
  await expect(page.getByLabel("Key prefix or id")).toHaveValue(prefix);
  await expect(page.getByLabel("Command to revoke the key")).toHaveText(new RegExp(`npm run keys -- revoke ${prefix}$`));
});
