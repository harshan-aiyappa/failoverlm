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
  await expect(page.locator("main").getByText(/Armed: .*next answer will go quiet \(stall\) after 3 tokens/)).toBeVisible();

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
  // Since F-28 the verdict's words are the chip's; since UX2-1 they say SLO (Meets SLO, Below SLO, Nothing to judge).
  await expect(tile.locator("[data-verdict-chip]")).toHaveText(/^(Meets SLO|Below SLO|Nothing to judge)$/);
  await expect(tile).toContainText(/judged requests over 30 days|No good or bad/);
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

// ---------- batch 2: words ----------

test("ux-22 and ux-23: the config line counts in words, and Settings says when it last checked", async ({ page }) => {
  await settled(page, "/settings");
  // The phone card says it too, hidden at this width: take the one in view.
  await expect(page.locator("main").getByText("2 routes, 1 provider", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/^Checked (just now|\d+ seconds ago) · every 15 s$/)).toBeVisible();
  await expect(page.getByText("The gateway the playground sends to; its /health is checked every 15 s.").filter({ visible: true })).toBeVisible();
});

test("ux-23: a metrics page says when its numbers were read", async ({ page }) => {
  for (const path of ["/", "/providers", "/routing", "/usage", "/budgets"]) {
    await settled(page, path);
    await expect(page.locator("main").getByText(/^as of \d{2}:\d{2}:\d{2}$/), path).toBeVisible();
  }
});

test("ux-20: one name for the request log, and attempts that failed say failed", async ({ page }) => {
  await settled(page, "/requests");
  await expect(page.getByRole("heading", { level: 1, name: "Request log" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Request log" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Started (local time)" })).toBeVisible();
  await expect(page.locator("main").getByText(/broke/)).toHaveCount(0);
});

test("ux-10: Models opens with the route names a caller sends", async ({ page }) => {
  await settled(page, "/models");
  await expect(page.getByText(/^Callers put a route name in the request's model field \(relay, relay-instruction\)\./)).toBeVisible();
});

test("ux-9: Providers puts failures beside answers, with the hints in view", async ({ page }) => {
  await settled(page, "/providers");
  await expect(page.locator("main dt").filter({ hasText: /^Failed$/ }).first()).toBeVisible();
  await expect(page.locator("main dd").filter({ hasText: /^breaker open or no budget$/ }).first()).toBeVisible();
});

test("ux-8: spend says how it's counted, and that it isn't a bill", async ({ page }) => {
  await settled(page, "/");
  await expect(page.locator("main").getByText(/not a bill/).first()).toBeVisible();
  await settled(page, "/usage");
  // UX2-4: the page's basis note says it once; the Spend tile no longer repeats it.
  await expect(page.locator("main").getByText(/not what a provider will bill|not a provider's invoice/).first()).toBeVisible();
});

test("ux-6 and ux-25: a route card keeps the config's facts apart from the window's live numbers, and dates the config", async ({ page }) => {
  await settled(page, "/routing");
  const live = page.locator("main").getByText(/^the last hour$/i).first();
  await expect(live).toBeVisible();
  await expect(live.locator("xpath=..").getByText("Live · Prometheus")).toBeVisible();
  await expect(page.getByText(/^Config as saved at \d{2} \w{3}, \d{2}:\d{2}:\d{2}; the gateway runs the config it started with/)).toBeVisible();
  await expect(page.locator("main").getByText("2 targets, in the order they're tried").first()).toBeVisible();
});

test("ux-12, ux-24 and ux-7: Budgets shows today's spend on the UTC day, and one precision per cap column", async ({ page }) => {
  await settled(page, "/budgets");
  const tile = page.getByText("Spent today (UTC), all tenants").locator("xpath=..");
  await expect(tile).toContainText(/\$\d/);
  await expect(tile).toContainText("All tenants together, settled spend only. Per-tenant balance needs the budget-balance endpoint.");
  await expect(page.getByText(/^Config as saved at /)).toBeVisible();
  const caps = await page.getByRole("table", { name: "Budget caps" }).locator("tbody tr td:nth-child(3)").allTextContents();
  const decimals = new Set(caps.map((text) => text.split(".")[1]?.length ?? 0));
  expect(decimals.size, caps.join(", ")).toBe(1);
  // A gap the console leaves on purpose says so.
  await expect(page.getByText("· done in the config file, on purpose")).toBeVisible();
});

test("ux-16 and ux-17: with keys off, Keys says what turns them on, and what the key builder's command is for", async ({ page }) => {
  await settled(page, "/keys");
  await expect(page.getByText(/To turn keys on, add "auth": \{\} to the config \(with FAILOVERLM_DATABASE_URL set\) and restart the gateway\./)).toBeVisible();
  await expect(page.getByText("Builds the command. Keys you make are stored but not checked until the config has an auth section")).toBeVisible();
  await expect(page.getByText("Keys aren't checked in this config, so revoking changes nothing until auth is on")).toBeVisible();
  await page.locator("#key-tenant").fill("acme");
  await expect(page.getByText(/^The CLI prints the key once\. Give it to the caller as Authorization: Bearer flm_live_…; nobody can show it again\./)).toBeVisible();
  await expect(page.getByPlaceholder("e.g. acme")).toBeVisible();
});

test("ux-24: the break panel arms and disarms in those words", async ({ page }) => {
  await settled(page, "/playground");
  await page.getByLabel("How it breaks").click();
  await page.getByRole("option", { name: "Don't break (disarm)" }).click();
  await expect(page.getByRole("button", { name: "Disarm" })).toBeVisible();
  await page.getByRole("button", { name: /More options/ }).click();
  // UX2-9: the placeholder is one word now; "(if empty)" clipped at 360 px.
  await expect(page.getByPlaceholder("default", { exact: true })).toBeVisible();
});

// ---------- batch 3: layout ----------

/** Pixels the page scrolls sideways: 0 when nothing runs off the side. */
async function sideways(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("visual-5: the backdrop scrolls away with the header instead of sitting fixed behind the content", async ({ page }) => {
  await settled(page, "/routing");
  const backdrop = page.locator("[data-backdrop]");
  await expect(backdrop).toHaveCSS("position", "absolute");
  const before = (await backdrop.boundingBox())?.y ?? 0;
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(300);
  const after = (await backdrop.boundingBox())?.y ?? 0;
  expect(after).toBeLessThan(before);
});

test("visual-5: on a phone the backdrop draws no tracks", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page, "/");
  // The signals are in the old backdrop and the new one; on a phone they're no longer drawn.
  const signals = page.locator(".backdrop-signal");
  expect(await signals.count()).toBeGreaterThan(0);
  for (const signal of await signals.all()) await expect(signal).toBeHidden();
});

test("visual-6: below 1024 px the navigation is a sheet and the page header stacks; at 1280 the navigation is in view", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 800 });
  await settled(page, "/routing");
  const nav = page.getByRole("navigation", { name: "Console" });
  await expect(nav).toBeHidden();
  await page.locator('[data-slot="sidebar-trigger"]').click();
  await expect(nav).toBeVisible();
  await page.keyboard.press("Escape");
  const title = page.getByRole("heading", { level: 1 });
  const lead = title.locator("xpath=following-sibling::p[1]");
  const freshness = page.locator("main").getByText(/^as of \d{2}:\d{2}:\d{2}$/);
  const titleBox = await title.boundingBox();
  const freshBox = await freshness.boundingBox();
  expect(titleBox && freshBox && freshBox.y > titleBox.y + titleBox.height - 1, `${JSON.stringify(titleBox)} ${JSON.stringify(freshBox)} ${await lead.count()}`).toBe(true);
  expect(await sideways(page)).toBe(0);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(nav).toBeVisible();
});

test("visual-7: at 768 px each route chain is all in a row or all in a column, never wrapped", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1000 });
  await settled(page, "/routing");
  const chains = page.locator("ol[data-row-from]");
  expect(await chains.count()).toBeGreaterThan(0);
  for (const chain of await chains.all()) {
    const boxes = await chain.locator("[data-target]").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), left: Math.round(r.left) })));
    const oneRow = new Set(boxes.map((b) => b.top)).size === 1;
    const oneColumn = new Set(boxes.map((b) => b.left)).size === 1;
    expect(oneRow || oneColumn, JSON.stringify(boxes)).toBe(true);
  }
  expect(await sideways(page)).toBe(0);
});

test("ux-11: the request log fits at 1280 px, with route and target in one column and the gap said under the table", async ({ page }) => {
  await settled(page, "/requests");
  await expect(page.getByRole("columnheader", { name: "Route → target" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Provider · model" })).toHaveCount(0);
  const took = await page.getByRole("columnheader", { name: /^Took/ }).boundingBox();
  expect(took && took.x + took.width <= 1280, JSON.stringify(took)).toBe(true);
  await expect(page.getByRole("cell", { name: /^relay(-instruction)? → fake · \S+$/ }).first()).toBeVisible();
  await expect(page.getByRole("note", { name: /Not available yet: .*request log/i })).toBeVisible();
  expect(await sideways(page)).toBe(0);
});

test("ux-13: the break panel comes first, aims at the route's first target, and says when a pick would wait", async ({ page }) => {
  // The break is answered here, not by the local stack, so this test leaves no break armed.
  await page.route("**/api/local-stack/scenario", (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await settled(page, "/playground");
  const breakPanel = page.getByRole("heading", { name: "Break the next answer" });
  const requestPanel = page.getByRole("heading", { name: "Request", exact: true });
  const breakBox = await breakPanel.boundingBox();
  const requestBox = await requestPanel.boundingBox();
  expect(breakBox && requestBox && breakBox.y < requestBox.y).toBe(true);

  const model = page.locator("#brk-model");
  await expect(model).toHaveText("primary");
  await model.click();
  await page.getByRole("option", { name: "backup" }).click();
  await expect(page.getByText("relay tries primary first; backup only answers if primary breaks.")).toBeVisible();

  await page.getByRole("button", { name: "Break it" }).click();
  const sendRow = page.getByRole("button", { name: "Send", exact: true }).locator("xpath=..");
  await expect(sendRow.getByText(/^Armed: backup's next answer will/)).toBeVisible();
});

test("visual-16: a source is a quiet label, a fixture stays a pill, and the open page is marked in the navigation", async ({ page }) => {
  await settled(page, "/routing");
  const live = page.locator('[data-source]:not([data-source="fixture"])').first();
  await expect(live).toBeVisible();
  await expect(live).toHaveCSS("border-top-width", "0px");
  await expect(live).toHaveCSS("text-transform", "uppercase");
  const active = page.getByRole("navigation", { name: "Console" }).locator('[data-active="true"]').first();
  expect(await active.evaluate((el) => getComputedStyle(el, "::before").width)).toBe("2px");

  await settled(page, "/requests");
  await expect(page.locator('[data-slot="badge"]').filter({ hasText: /fixture/i }).first()).toBeVisible();
});

test("visual-17: one corner radius, 6 px", async ({ page }) => {
  await settled(page, "/");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--radius").trim())).toMatch(/^0?\.375rem$/);
});

test("visual-21: at 1280 px the overview tiles sit in two even rows of two, beside the hero", async ({ page }) => {
  // Since F-28 the four tiles are a 2 × 2 block beside the hero (the whole grid is in bento.spec.ts). The
  // finding still holds: every tile the same height, so no row stretches around one long hint.
  await settled(page, "/");
  const tiles = await page.locator("[data-slo-hero]").evaluate((hero) =>
    [...(hero.parentElement?.children ?? [])].slice(1, 5).map((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height) };
    }),
  );
  expect(tiles).toHaveLength(4);
  // Rows, allowing a pixel of rounding between tiles in the same one.
  const rows = tiles.reduce<number[]>((found, { top }) => (found.some((row) => Math.abs(row - top) <= 2) ? found : [...found, top]), []);
  expect(rows.length, JSON.stringify(tiles)).toBe(2);
  const heights = tiles.map((t) => t.height);
  expect(Math.max(...heights) - Math.min(...heights), JSON.stringify(tiles)).toBeLessThanOrEqual(1);
});

test("visual-25: a section heading is an eyebrow, and a gap notice sits on the card colour", async ({ page }) => {
  await settled(page, "/budgets");
  const heading = page.getByRole("heading", { name: "Spend today, and refusals in the window" });
  await expect(heading).toHaveCSS("text-transform", "uppercase");
  await expect(heading).toHaveCSS("font-size", "11px");
  const card = await page.locator('[data-slot="card"]').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(page.getByRole("note").first()).toHaveCSS("background-color", card);
});

// Batch 4: charts (§18.5). These read what the local stack always has, in CI too: plain answers on
// relay, so spend, tokens and the outcome bars have data; failovers may not.

/** The colours of a chart's series lines (ECharts draws them as 2 px unfilled paths). */
async function lineColours(page: Page, name: string): Promise<string[]> {
  const strokes = await page.locator(`#main [role="img"][aria-label^="${name}"] svg path[fill="none"][stroke-width="2"]`).evaluateAll((paths) => paths.map((path) => path.getAttribute("stroke") ?? ""));
  return [...new Set(strokes)];
}

/** A CSS colour token as the browser computes it, to compare with an element's computed colour. */
async function tokenColour(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

test("visual-9: on Usage, input and output tokens don't take a model's colour", async ({ page }) => {
  await settled(page, "/usage");
  const models = await lineColours(page, "Spend an hour by model");
  const tokens = await lineColours(page, "Tokens a minute");
  expect(models.length).toBeGreaterThan(0);
  expect(tokens.length).toBeGreaterThan(0);
  expect(tokens.filter((colour) => models.includes(colour))).toEqual([]);
});

test("visual-10: bars that name no model are drawn in the neutral, not the first category colour", async ({ page }) => {
  // Usage's route bars: Overview's outcome bars became text rows in the hero (F-28), checked in test/overview-bento.
  await settled(page, "/usage");
  const neutral = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chart-neutral").trim());
  expect(neutral).toMatch(/^#[0-9a-f]{6}$/i);
  const bars = page.locator('#main [role="img"][aria-label^="Spend by route"] svg path');
  await expect(bars.and(page.locator(`[fill="${neutral}"]`)).first()).toBeAttached();
  const first = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chart-1").trim());
  await expect(bars.and(page.locator(`[fill="${first}"]`))).toHaveCount(0);
});

test("visual-11 and visual-12: live is cyan, and nothing in the content breathes; the sidebar's dots ping slowly", async ({ page }) => {
  await settled(page, "/");
  const live = page.locator('#main [data-source="prometheus"]').first();
  await expect(live).toHaveCSS("color", await tokenColour(page, "--primary"));
  const signal = await tokenColour(page, "--signal");
  await expect(page.locator("#main span.size-2.rounded-full").first()).toHaveCSS("background-color", signal);
  const looping = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity)
        .map((a) => (a.effect as KeyframeEffect | null)?.target)
        .filter((el): el is Element => el instanceof Element && el.closest("#main") !== null && el.closest("[data-backdrop]") === null).length,
  );
  expect(looping).toBe(0);
  const ping = page.getByRole("region", { name: "Data sources" }).locator(".animate-ping-soft").first();
  await expect(ping).toHaveCSS("animation-duration", "3.2s");
});

test("visual-14: chart times are on a 24-hour clock and no axis label is cut off at the edge", async ({ page }) => {
  for (const path of ["/", "/providers", "/usage", "/routing"]) {
    await settled(page, path);
    const texts = await page.locator('#main [role="img"] svg').evaluateAll((svgs) =>
      svgs.flatMap((svg) => {
        const box = svg.getBoundingClientRect();
        return [...svg.querySelectorAll("text")].map((text) => {
          const r = text.getBoundingClientRect();
          return { text: text.textContent ?? "", inside: r.width === 0 || (r.left >= box.left - 1 && r.right <= box.right + 1) };
        });
      }),
    );
    expect(texts.filter((t) => !t.inside).map((t) => `${path}: ${t.text}`)).toEqual([]);
    expect(texts.filter((t) => /\b(AM|PM)\b/.test(t.text)).map((t) => `${path}: ${t.text}`)).toEqual([]);
    expect(texts.some((t) => /^\d{2}:\d{2}$/.test(t.text)), path).toBe(true);
  }
});

test("visual-14: a chart's tooltip says the time the point is from", async ({ page }) => {
  await settled(page, "/");
  const chart = page.locator('#main [role="img"][aria-label^="Requests a minute by SLI class"]');
  // Below the fold at 1280 px since F-28: the pointer only reaches what is on screen.
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.6);
  const today = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(new Date());
  await expect(chart.getByText(new RegExp(`^${today}, \\d{2}:\\d{2}$`))).toBeVisible();
});

test.describe("at 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("ux-18: Keys lists each key as a card, status and prefix first", async ({ page }) => {
    await settled(page, "/keys");
    const list = page.getByRole("list", { name: "Keys" });
    await expect(list).toBeVisible();
    await expect(page.getByRole("table", { name: "Keys" })).toBeHidden();
    const first = list.getByRole("listitem").first();
    await expect(first).toContainText(/^(active|revoked|expired)/);
    await expect(first.locator(".font-mono").first()).toHaveText(/^flm_\w+…$/);
    expect(await sideways(page)).toBe(0);
  });

  test("ux-19: Settings shows each source as a card with its detail, and the fixtures line wraps", async ({ page }) => {
    await settled(page, "/settings");
    const sources = page.getByRole("list", { name: "Data sources" });
    await expect(sources).toBeVisible();
    await expect(sources.getByRole("listitem")).toHaveCount(4);
    await expect(sources.getByText("answered in", { exact: false }).first()).toBeVisible();
    await expect(page.getByRole("table", { name: "Data sources" })).toBeHidden();
    const fixtures = page.getByText("on: the request log and keys show synthetic rows, each labelled");
    const box = await fixtures.boundingBox();
    expect(box && box.x + box.width <= 390, JSON.stringify(box)).toBe(true);
    expect(await sideways(page)).toBe(0);
  });
});

// ---------- batch 5: motion and performance (QA report §18.6) ----------

test("visual-15: content rises in 320 ms, and a row of cards settles within 160 ms of the first", async ({ page }) => {
  await settled(page, "/");
  await expect(page.locator('#main [data-slot="card"]').first()).toHaveCSS("animation-duration", "0.32s");
  const delays = await page.locator("#main .grid > *").evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).animationDelay)));
  expect(delays.length).toBeGreaterThan(4);
  expect(Math.max(...delays)).toBeLessThanOrEqual(0.16);
});

test("a11y-23: the header doesn't blur, the glow is still, and the backdrop's signals pause once scrolled away", async ({ page }) => {
  await settled(page, "/");
  await expect(page.locator("header").first()).toHaveCSS("backdrop-filter", "none");
  expect(await page.locator(".backdrop-glow").evaluate((el) => el.getAnimations().length)).toBe(0);
  const backdrop = page.locator("[data-backdrop]");
  const running = () =>
    backdrop.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length);
  await expect(backdrop).not.toHaveAttribute("data-paused");
  expect(await running()).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(backdrop).toHaveAttribute("data-paused", "");
  await expect.poll(running).toBe(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(backdrop).not.toHaveAttribute("data-paused");
  await expect.poll(running).toBeGreaterThan(0);
});

test("a11y-22: the Latin sans is the one font preloaded, and an English page doesn't fetch Latin Extended", async ({ page }) => {
  await settled(page, "/");
  const preloads = page.locator('link[rel="preload"][as="font"]');
  await expect(preloads).toHaveCount(1);
  await expect(preloads).toHaveAttribute("href", /ibm_plex_sans_latin_wght/);
  await page.evaluate(() => document.fonts.ready);
  const fetched = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.endsWith(".woff2")),
  );
  expect(fetched.some((name) => /ibm_plex_sans_latin_wght/.test(name))).toBe(true);
  expect(fetched.filter((name) => /latin_ext/.test(name))).toEqual([]);
});
