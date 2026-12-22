import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { PAGES } from "./pages";

for (const scheme of ["light", "dark"] as const) {
  test.describe(`every page, ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    for (const [path, heading] of PAGES) {
      test(`${heading} loads with no errors and no WCAG 2.2 AA violations`, async ({ page }) => {
        const errors: string[] = [];
        page.on("console", (m) => {
          if (m.type() === "error") errors.push(m.text());
        });
        page.on("pageerror", (e) => errors.push(String(e)));
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(700); // the entrance animation settles
        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        const found = axe.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
        expect(found, found.join("\n")).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
  });
}
