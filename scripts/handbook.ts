/**
 * Builds the handbook: docs/handbook/src/chapters/*.html, in name order, into
 * docs/handbook/FailoverLM-handbook.html (open it with any static server) and
 * docs/handbook/FailoverLM-handbook.pdf (A4).
 *
 *   npm run handbook            build both, and check them
 *   npm run handbook -- --html  the HTML only (no browser needed)
 *   npm run handbook -- --extra <dir> --out <dir>
 *                               also take the .html chapters in another folder (notes kept outside
 *                               this repo), and write both files there instead of docs/handbook
 *
 * A chapter whose <section> has data-toc="Part 4" adds itself to the contents, after the chapter
 * before it, so an extra chapter needs no edit to the chapters here.
 *
 * Needs Google Chrome installed (playwright-core drives it; no browser download).
 *
 * The checks fail the build:
 * - every file a chapter links to (<a class="file" data-path="src/…">) must exist,
 *   so a rename can't leave the handbook pointing at nothing;
 * - no sideways scroll on screen at 360, 390, 768 and 1280 px;
 * - nothing wider than the A4 text column in print;
 * - every image loads.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = `${root}docs/handbook/`;
const REPO_URL = "https://github.com/harshan-aiyappa/failoverlm/blob/main/";

const { values } = parseArgs({
  options: {
    html: { type: "boolean", default: false },
    extra: { type: "string" },
    out: { type: "string" },
  },
});
const outDir = values.out === undefined ? dir : `${resolve(values.out)}/`;
const htmlOut = `${outDir}FailoverLM-handbook.html`;
const pdfOut = `${outDir}FailoverLM-handbook.pdf`;
const shown = (path: string): string => (path.startsWith(root) ? path.slice(root.length) : path);

const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = git("rev-parse", "--short", "HEAD");
const commitDate = git("log", "-1", "--format=%cs");
const built = new Date().toISOString().slice(0, 10);

const problems: string[] = [];

const CHAPTER_NAME = /^\d{2}[a-z]?-[a-z0-9-]+\.html$/;
const chapterDirs = [`${dir}src/chapters`, ...(values.extra === undefined ? [] : [resolve(values.extra)])];
const chapterFiles = chapterDirs
  // Chapters are named NN-name.html (or NNa-name.html), so a built handbook in the same folder is never read back in.
  .flatMap((folder) => readdirSync(folder).filter((name) => CHAPTER_NAME.test(name)).map((name) => ({ name, path: `${folder}/${name}` })))
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
let chapters = chapterFiles.map((file) => readFileSync(file.path, "utf8")).join("\n");

// Contents: a chapter marked data-toc="Part N" joins the list after the chapter before it.
const sections = [...chapters.matchAll(/<section class="chapter[^"]*" id="([^"]+)"(?: data-toc="([^"]+)")?[^>]*>[\s\S]*?<h1>([^<]+)<\/h1>/g)];
for (const [index, section] of sections.entries()) {
  const [, id, part, title] = section;
  if (part === undefined) continue;
  const tocStart = chapters.indexOf('<ol class="toc">');
  const tocEnd = chapters.indexOf("</ol>", tocStart);
  const toc = chapters.slice(tocStart, tocEnd);
  const before = sections
    .slice(0, index)
    .reverse()
    .map(([, earlier]) => toc.match(new RegExp(`\\n[^\\n]*href="#${earlier}"[^\\n]*</li>\\n`)))
    .find((line) => line !== null);
  if (tocStart < 0 || before === undefined || before.index === undefined) {
    problems.push(`chapter ${id} asks for a contents line, but there's no contents entry to put it after`);
    continue;
  }
  const at = tocStart + before.index + before[0].length;
  const line = `    <li><span class="where">${part}</span><a href="#${id}">${title}</a></li>\n`;
  chapters = chapters.slice(0, at) + line + chapters.slice(at);
}

// File links: check the path exists, then point them at the repo on GitHub.
chapters = chapters.replace(/<a class="file" data-path="([^"]+)"(?: data-line="(\d+(?:-\d+)?)")?>/g, (_match, path: string, line?: string) => {
  if (!existsSync(`${root}${path}`)) problems.push(`a chapter links to ${path}, which doesn't exist`);
  const anchor = line === undefined ? "" : `#L${line.replace("-", "-L")}`;
  return `<a class="file" href="${REPO_URL}${path}${anchor}">`;
});
// A table's header row becomes a <thead>, so a table that breaks across pages prints its header again on the next page.
chapters = chapters.replace(/<table([^>]*)>(\s*)<tr>((?:\s*<th\b[^>]*>[\s\S]*?<\/th>)+\s*)<\/tr>/g, "<table$1>$2<thead><tr>$3</tr></thead>");
chapters = chapters.replaceAll("{{commit}}", commit).replaceAll("{{commit_date}}", commitDate).replaceAll("{{built}}", built);

const template = readFileSync(`${dir}src/template.html`, "utf8");
let html = template.replace("{{chapters}}", chapters);
// Written elsewhere: point the stylesheet and images back at docs/handbook.
if (outDir !== dir) {
  html = html.replace(/(src|href)="([^"#:]+)"/g, (_match, attribute: string, path: string) =>
    isAbsolute(path) ? `${attribute}="${path}"` : `${attribute}="${encodeURI(relative(dirname(htmlOut), resolve(dir, path)))}"`,
  );
}
writeFileSync(htmlOut, html);
console.log(`HTML: ${shown(htmlOut)} (${chapterFiles.length} chapters, commit ${commit})`);

if (!values.html) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlOut).href);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const broken = await page.evaluate(() =>
      [...document.images].filter((image) => !image.complete || image.naturalWidth === 0).map((image) => image.getAttribute("src") ?? "?"),
    );
    for (const src of broken) problems.push(`image didn't load: ${src}`);

    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (sideways > 0) {
        const culprits = await page.evaluate(() =>
          [...document.querySelectorAll("main *")]
            .filter((element) => {
              const box = element.getBoundingClientRect();
              return box.right > window.innerWidth + 0.5 && !element.closest(".tbl-wrap, pre");
            })
            .slice(0, 5)
            .map((element) => `${element.tagName.toLowerCase()}.${[...element.classList].join(".")} "${(element.textContent ?? "").trim().slice(0, 40)}"`),
        );
        problems.push(`sideways scroll of ${sideways}px at ${width}px wide: ${culprits.join("; ")}`);
      }
    }

    // Print: answers fold away on screen, but paper can't be tapped, so the PDF shows them all.
    await page.evaluate(() => {
      for (const answer of document.querySelectorAll("details.ans")) answer.setAttribute("open", "");
    });

    // Print: the A4 text column is 210 − 2 × 15 mm = 180 mm.
    await page.emulateMedia({ media: "print" });
    await page.setViewportSize({ width: Math.floor((180 / 25.4) * 96), height: 1100 });
    const tooWide = await page.evaluate(() => {
      const main = document.querySelector("main");
      if (main === null) return ["no <main>"];
      const right = main.getBoundingClientRect().right;
      return [...document.querySelectorAll("main .chapter *")]
        .filter((element) => element.getBoundingClientRect().right > right + 1)
        .slice(0, 8)
        .map((element) => `${element.tagName.toLowerCase()} "${(element.textContent ?? "").trim().slice(0, 50)}"`);
    });
    for (const what of tooWide) problems.push(`wider than the A4 column in print: ${what}`);

    // Render to a side file, then swap it in with one rename: a viewer that has the PDF open
    // reloads a whole file, never a half-written one.
    const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true, outline: true, tagged: true });
    writeFileSync(`${pdfOut}.part`, pdf);
    renameSync(`${pdfOut}.part`, pdfOut);
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    console.log(`PDF:  ${shown(pdfOut)} (${pages} pages)`);
  } finally {
    await browser.close();
  }
}

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}
console.log("Checks: file links, screen widths, print width and images all fine.");
