/**
 * Exercise 7: docs/slo.md is a design document, so this only checks its shape: every section has
 * something in it, and the six panels it names are on the provisioned dashboard. Whether the
 * arguments hold is for review, not a test.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const EXERCISE = { todo: "exercise 7: write docs/slo.md (docs/learn/08)" };
const SECTIONS = ["The SLI", "The SLO, and why that number", "The error budget", "Burn-rate alerts", "The first six panels"];

describe("docs/slo.md (exercise 7)", () => {
  it("fills in every section", EXERCISE, async () => {
    const doc = await readFile(new URL("../docs/slo.md", import.meta.url), "utf8");
    for (const [i, section] of SECTIONS.entries()) {
      const start = doc.indexOf(`## ${section}`);
      assert.ok(start >= 0, `missing "## ${section}"`);
      const next = SECTIONS[i + 1];
      const body = doc.slice(start + section.length + 3, next === undefined ? undefined : doc.indexOf(`## ${next}`)).trim();
      assert.ok(body.length >= 80, `"${section}" is empty or one line`);
    }
  });

  it("names six panels that are on the dashboard, each as a ### heading with its question", EXERCISE, async () => {
    const doc = await readFile(new URL("../docs/slo.md", import.meta.url), "utf8");
    const dashboard = JSON.parse(await readFile(new URL("../observability/dashboards/failoverlm.json", import.meta.url), "utf8")) as { panels: { title: string; type: string }[] };
    const titles = new Set(dashboard.panels.filter((panel) => panel.type !== "row").map((panel) => panel.title));
    const named = [...doc.slice(doc.indexOf("## The first six panels")).matchAll(/^### (.+)$/gm)].map((match) => (match[1] ?? "").trim());
    assert.equal(named.length, 6, `${named.length} panels named`);
    for (const name of named) assert.ok(titles.has(name), `"${name}" isn't a panel on the dashboard (add it there, or use its title)`);
  });
});
