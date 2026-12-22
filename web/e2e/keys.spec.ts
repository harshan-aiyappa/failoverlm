import { expect, test } from "@playwright/test";

type CopiedWindow = { __copied: string[] };

test("the key builder writes a safely quoted command and copies it", async ({ page, context, browserName }) => {
  // Playwright can grant clipboard access only in Chromium, which reads the real clipboard back. In
  // Firefox and WebKit the test records what the page hands to navigator.clipboard.writeText instead.
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  else
    await page.addInitScript(() => {
      const copied: string[] = [];
      (window as unknown as CopiedWindow).__copied = copied;
      navigator.clipboard.writeText = async (text: string) => {
        copied.push(text);
      };
    });
  await page.goto("/keys");
  // The form is in the server's HTML, so it can be typed into before React takes the page over; typing
  // that early isn't seen by the form until the next keystroke. Wait for the page to settle first.
  await page.waitForLoadState("networkidle");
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
  const copied = browserName === "chromium" ? await page.evaluate(() => navigator.clipboard.readText()) : await page.evaluate(() => (window as unknown as CopiedWindow).__copied.join("\n"));
  expect(copied).toContain("--tenant acme");
});

// Changed requirement (P1 review): the listed keys are labelled fixtures, not keys in the store, so
// their rows offer no Revoke. The revoke command is built from a typed prefix, checked as before; the
// row → form path for a live key list is covered in test/keys-view.test.tsx.
test("fixture key rows offer no Revoke, and a typed prefix builds the revoke command", async ({ page }) => {
  await page.goto("/keys");
  await page.waitForLoadState("networkidle"); // as above: the revoke field is in the server's HTML
  const table = page.getByRole("table", { name: "Keys" });
  await expect(table).toBeVisible();
  await expect(page.getByText(/Development fixture: synthetic keys/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Revoke flm_live_/ })).toHaveCount(0);

  const prefix = ((await table.getByText(/^flm_live_fx/).first().textContent()) ?? "").replace("…", "");
  expect(prefix).toMatch(/^flm_live_fx\w{6}$/);
  await page.getByLabel("Key prefix or id").fill(prefix);
  await expect(page.getByLabel("Key prefix or id")).toHaveValue(prefix);
  await expect(page.getByLabel("Command to revoke the key")).toHaveText(new RegExp(`npm run keys -- revoke ${prefix}$`));
});
