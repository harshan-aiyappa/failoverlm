import { expect, test, type Page } from "@playwright/test";

/**
 * F-28, the bento Overview (FAILOVERLM_E2E_QA_REPORT.md §19). The grid follows the room the content
 * has, not the screen, so these check the real geometry. Axe (light and dark), touch sizes and layout
 * shift on Overview are already covered page by page in pages, mobile and review-fixes.
 */

const CELLS = [
  "Went well (SLI)",
  "Requests",
  "Spend",
  "Duration, p95",
  "Fallbacks",
  "Mid-answer failovers",
  "Requests a minute, by SLI class",
  "Time to first token, p95, by model",
];

type Box = { name: string; x: number; y: number; w: number; h: number };

/** Each grid cell's box, in DOM order, named by its title, plus the grid's own box. */
async function cells(page: Page): Promise<{ grid: Box; cells: Box[] }> {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  // The numbers are in: the hero's verdict chip replaces its placeholder.
  await expect(page.locator("[data-slo-hero] [data-verdict-chip]")).toBeVisible();
  return page.locator("[data-slo-hero]").evaluate((hero) => {
    const box = (el: Element, name: string) => {
      const r = el.getBoundingClientRect();
      return { name, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const grid = hero.parentElement as HTMLElement;
    return {
      grid: box(grid, "grid"),
      cells: [...grid.children].map((cell) => box(cell, cell.querySelector("h3")?.textContent ?? cell.querySelector("p")?.textContent ?? "?")),
    };
  });
}

/** Cells sorted by where they sit (top, then left) must be in DOM order: what you see is what a screen reader reads. */
function visualOrder(boxes: Box[]): string[] {
  return [...boxes].sort((a, b) => a.y - b.y || a.x - b.x).map((b) => b.name);
}

test("F-28: at 1280 px the hero spans two rows beside four tiles, and failovers take the whole width", async ({ page }) => {
  const { grid, cells: boxes } = await cells(page);
  expect(boxes.map((b) => b.name)).toEqual(CELLS);
  const [hero, requests, spend, p95, fallbacks, failovers, sli, ttft] = boxes as [Box, Box, Box, Box, Box, Box, Box, Box];
  // Four tiles in two rows to the hero's right, and the hero exactly as tall as both rows.
  for (const tile of [requests, spend, p95, fallbacks]) expect(tile.x).toBeGreaterThan(hero.x + hero.w);
  expect(requests.y).toBe(hero.y);
  expect(spend.y).toBe(hero.y);
  expect(p95.y).toBe(fallbacks.y);
  expect(p95.y).toBeGreaterThan(requests.y + requests.h);
  expect(Math.abs(fallbacks.y + fallbacks.h - (hero.y + hero.h))).toBeLessThanOrEqual(1);
  // The failover card: the full width of the grid, under the hero.
  expect(failovers.w).toBe(grid.w);
  expect(failovers.y).toBeGreaterThan(hero.y + hero.h);
  // The two charts side by side, half each.
  expect(sli.y).toBe(ttft.y);
  expect(Math.abs(sli.w - ttft.w)).toBeLessThanOrEqual(1);
  expect(visualOrder(boxes)).toEqual(CELLS);
});

test("F-28: the failover summary sits beside its chart when the card is wide, and shows the count and reasons", async ({ page }) => {
  await cells(page);
  const card = page.locator('[data-slot="card"]', { has: page.getByRole("heading", { name: "Mid-answer failovers", exact: true }) });
  const summary = card.locator(".border-failover");
  await expect(summary).toBeVisible();
  await expect(summary.getByText("Why they happened")).toBeVisible();
  const chart = card.locator("[data-plot], [role='img']").first();
  const [s, c] = await Promise.all([summary.boundingBox(), chart.boundingBox()]);
  expect(s && c && c.x).toBeGreaterThan((s?.x ?? 0) + (s?.width ?? 0));
  // Switching to the table keeps the summary where it is.
  await card.getByRole("radio", { name: /table/i }).click();
  await expect(card.getByRole("table")).toBeVisible();
  expect((await summary.boundingBox())?.x).toBe(s?.x);
});

test.describe("F-28 at 768 px", () => {
  test.use({ viewport: { width: 768, height: 900 }, hasTouch: true });

  // The review's VIS-1: no row-spanning hero beside two half-empty tiles in the middle layout.
  test("the hero takes the whole width, its share beside the outcomes, over a 2 × 2 block of even tiles", async ({ page }) => {
    const { grid, cells: boxes } = await cells(page);
    const [hero, requests, spend, p95, fallbacks] = boxes as [Box, Box, Box, Box, Box];
    expect(hero.w).toBe(grid.w);
    expect(requests.y).toBeGreaterThan(hero.y + hero.h);
    expect([requests.y, p95.y]).toEqual([spend.y, fallbacks.y]);
    expect(new Set([requests.h, spend.h]).size).toBe(1);
    const share = await page.locator("[data-slo-hero] > div").nth(1).boundingBox();
    const outcomes = await page.locator("[data-slo-hero] > div").nth(2).boundingBox();
    expect(outcomes && share && outcomes.x).toBeGreaterThan((share?.x ?? 0) + (share?.width ?? 0));
  });
});

for (const width of [360, 768, 1280, 1680]) {
  test.describe(`F-28 at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 800 });

    test("reading order is the visual order, and nothing scrolls sideways", async ({ page }) => {
      const { grid, cells: boxes } = await cells(page);
      expect(visualOrder(boxes)).toEqual(CELLS);
      for (const b of boxes) expect(b.x + b.w, `${b.name} overflows the grid`).toBeLessThanOrEqual(grid.x + grid.w + 1);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways).toBe(0);
    });
  });
}
