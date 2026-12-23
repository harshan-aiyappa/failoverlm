import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PAGES } from "./pages";

/**
 * Regression checks for the P2 and P3 findings of the V1.1 review (FAILOVERLM_E2E_QA_REPORT.md §18).
 * Each test names its finding: a11y-N, ux-N or visual-N, the number in that review.
 */

async function settled(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

// a11y-10: one top-level main, a banner, a named navigation, and no heading level skipped. These are
// axe best-practice rules, so the WCAG run in pages.spec.ts doesn't include them.
const STRUCTURE_RULES = [
  "landmark-no-duplicate-main",
  "landmark-main-is-top-level",
  "landmark-one-main",
  "landmark-banner-is-top-level",
  "landmark-unique",
  "region",
  "heading-order",
  "page-has-heading-one",
];
test("a11y-10: every page has one main, a banner, a named nav and headings in order", async ({ page }) => {
  for (const [path] of PAGES) {
    await settled(page, path);
    const axe = await new AxeBuilder({ page }).withRules(STRUCTURE_RULES).analyze();
    const found = axe.violations.map((v) => `${path} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    expect(found, found.join("\n")).toEqual([]);
    await expect(page.getByRole("main")).toHaveCount(1);
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "Console" })).toHaveCount(1);
    // The palette's hidden title is no longer a heading on the page.
    await expect(page.getByRole("heading", { name: "Command palette" })).toHaveCount(0);
  }
});

test("a11y-11: the navigation button says whether the navigation is open, and which element it controls", async ({ page }) => {
  await settled(page, "/models");
  const toggle = page.locator('[data-slot="sidebar-trigger"]');
  const controls = await toggle.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  const before = await toggle.getAttribute("aria-expanded");
  expect(before === "true" || before === "false").toBe(true);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", before === "true" ? "false" : "true");
  // When it's open, the element it names is the navigation.
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(page.locator(`#${controls}`)).toHaveAttribute("aria-label", "Console");
});

test("a11y-12: a field's hint and its error are announced with the control", async ({ page }) => {
  await settled(page, "/playground");
  const prompt = page.getByLabel("Message");
  await expect(prompt).toHaveAccessibleDescription("⌘/Ctrl + Enter sends.");
  await expect(prompt).toHaveAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");

  await settled(page, "/keys");
  const tenant = page.getByLabel("Tenant");
  await expect(tenant).toHaveAccessibleDescription(/Who pays for this key's requests/);
  await tenant.fill("Acme");
  await tenant.blur();
  await expect(tenant).toHaveAccessibleDescription(/Who pays.*Lower-case letters/);
  await tenant.fill("acme");
  await expect(tenant).not.toHaveAccessibleDescription(/Lower-case letters/);
});

test("a11y-12: the break form's error sits under the field it's about", async ({ page }) => {
  await settled(page, "/playground");
  const after = page.getByLabel("After tokens");
  await after.fill("900");
  await expect(after).toHaveAccessibleDescription("A whole number, 0 to 200");
});

test("a11y-13: the key builder has one quiet status line, not a live region around the command", async ({ page }) => {
  await settled(page, "/keys");
  const form = page.locator("form").filter({ has: page.getByLabel("Tenant") });
  await expect(form.locator("[aria-live]")).toHaveCount(0);
  await page.getByLabel("Tenant").fill("acme");
  await expect(form.getByRole("status")).toHaveText("The command is ready, below.");
  // The command is named, and the name is on an element that can carry it.
  await expect(page.getByLabel("Command to make the key")).toHaveJSProperty("tagName", "FIGURE");
});

test("a11y-14: focus moves from Send to Stop and back, and the shortcut doesn't restart a running stream", async ({ page }) => {
  await settled(page, "/playground");
  // A slow answer, so the stream is still running while the keys are pressed.
  await page.getByLabel("How it breaks").click();
  await page.getByRole("option", { name: "Go quiet (stall)" }).click();
  await page.getByLabel("After tokens").fill("3");
  await page.getByRole("button", { name: "Break it" }).click();
  await expect(page.locator("main").getByText(/next answer: go quiet \(stall\) after 3 tokens/)).toBeVisible();

  const send = page.getByRole("button", { name: "Send", exact: true });
  await send.focus();
  await page.keyboard.press("Enter");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeFocused();
  await expect(page.getByRole("button", { name: /Streaming/ })).toHaveAttribute("aria-disabled", "true");

  await page.getByLabel("Message").press("ControlOrMeta+Enter");
  await stop.press("Enter");
  await expect(page.getByText("Stopped here", { exact: true })).toBeVisible();
  await expect(send).toBeFocused();
  // One run in the history: the shortcut didn't start a second one.
  await expect(page.getByRole("button", { name: /Explain in three sentences/ })).toHaveCount(1);
});

test("a11y-15: clicking a legend entry doesn't hide its series", async ({ page }) => {
  await settled(page, "/");
  const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole("heading", { name: "Requests a minute, by SLI class" }) });
  const chart = card.getByRole("img");
  await expect(chart.locator("svg")).toBeVisible();
  const legend = chart.locator("svg text").filter({ hasText: /^(good|excluded|bad)$/ }).first();
  test.skip((await legend.count()) === 0, "no legend: the window has one class or none");
  const paths = await chart.locator("svg path").count();
  await legend.click();
  await page.waitForTimeout(600);
  expect(await chart.locator("svg path").count()).toBe(paths);
});

test("a11y-16 and ux-4: the SLI tile says in words whether the window meets the SLO", async ({ page }) => {
  await settled(page, "/");
  const tile = page.locator("[data-rise]").filter({ hasText: "Went well (SLI)" });
  await expect(tile).toContainText(/Meets the 99\.5% SLO in this window|Below the 99\.5% SLO in this window|No good or bad requests in this window/);
  await expect(tile).toContainText(/judged over 30 days|No good or bad/);
});

test("a11y-25: at the last page, Next keeps focus and says it's unavailable", async ({ page }) => {
  await settled(page, "/requests?size=100");
  const pages = Number((await page.getByText(/^Page 1 of \d+$/).innerText()).split(" of ")[1]);
  await settled(page, `/requests?size=100&page=${pages - 2}`);
  const next = page.getByRole("button", { name: "Next page" });
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(next).toBeFocused();
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
});

test("a11y-25: a loading panel is a status with words", async ({ page }) => {
  // Hold the metrics answer back so the panels stay in their loading state.
  await page.route("**/api/metrics/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue().catch(() => {});
  });
  await page.goto("/usage");
  await expect(page.getByRole("status").filter({ hasText: "Loading" }).first()).toBeAttached();
});

test.describe("at 320 px", () => {
  test.use({ viewport: { width: 320, height: 720 } });
  test("a11y-17: the phone list shows each attempt's whole target, wrapped, not cut off", async ({ page }) => {
    await settled(page, "/requests");
    const line = page.locator("li p.font-mono").filter({ hasText: "→" }).first();
    await expect(line).toBeVisible();
    const cut = await line.evaluate((el) => getComputedStyle(el).textOverflow === "ellipsis" || el.scrollWidth > el.clientWidth);
    expect(cut).toBe(false);
  });
});
