// The static export, as `npm run build` leaves it in site/out/ (the test script builds first): the
// home page and one page behind each of the six tabs, each in the shell.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { slugOf } from "../lib/slug";

const OUT = new URL("../out/", import.meta.url);

const TABS = [
  { label: "Install", path: "install" },
  { label: "Tutorials", path: "tutorials" },
  { label: "Tools", path: "tools" },
  { label: "Skills", path: "skills" },
  { label: "Commands", path: "commands" },
  { label: "Utilities", path: "utilities" },
];

function page(path: string): string {
  return readFileSync(new URL(path ? `${path}/index.html` : "index.html", OUT), "utf8");
}

describe("the static export", () => {
  it("has a home page and a page behind each tab", () => {
    expect(existsSync(new URL("index.html", OUT))).toBe(true);
    for (const tab of TABS) expect(existsSync(new URL(`${tab.path}/index.html`, OUT)), tab.path).toBe(true);
  });

  it("has the favicon, as SVG with an .ico and an Apple touch icon beside it, linked from each page", () => {
    for (const file of ["icon.svg", "favicon.ico", "apple-icon.png"]) expect(existsSync(new URL(file, OUT)), file).toBe(true);
    const head = /<head>.*?<\/head>/s.exec(page(""))?.[0] ?? "";
    expect(head).toMatch(/<link rel="icon" href="\/icon\.svg[^"]*"[^>]*type="image\/svg\+xml"/);
    expect(head).toMatch(/<link rel="icon" href="\/favicon\.ico[^"]*"/);
    expect(head).toMatch(/<link rel="apple-touch-icon" href="\/apple-icon\.png[^"]*"/);
  });

  it("shows every tab in each page's shell, the page's own tab marked current", () => {
    for (const current of TABS) {
      const html = page(current.path);
      const tabs = /<nav aria-label="Sections".*?<\/nav>/s.exec(html)?.[0] ?? "";
      for (const tab of TABS) expect(tabs, `${current.path} links ${tab.path}`).toContain(`href="/${tab.path}/"`);
      expect(tabs.match(/aria-current="page"/g), `${current.path} marks one tab`).toHaveLength(1);
      expect(tabs).toMatch(new RegExp(`<a[^>]*aria-current="page"[^>]*href="/${current.path}/"|<a[^>]*href="/${current.path}/"[^>]*aria-current="page"`));
    }
  });

  it("shows the core version it was built from", () => {
    const core = JSON.parse(readFileSync(new URL("../../packages/core/package.json", import.meta.url), "utf8")) as { version: string };
    for (const path of ["", ...TABS.map((tab) => tab.path)]) expect(page(path), path || "home").toContain(`sc2-adjutant ${core.version}`);
  });

  it("links to the mapping reference and the Plugin docs, and leaves a slot for search", () => {
    const html = page("");
    expect(html).toContain('href="https://screference.antioch.games"');
    expect(html).toContain('href="https://github.com/TeamAntioch/sc2-adjutant/blob/main/docs/plugin-api.md"');
    expect(html).toContain("data-search-slot");
  });

  it("has a page tree and an on-this-page column around each tab's page but the Tutorials'", () => {
    for (const tab of TABS.filter(({ path }) => path !== "tutorials")) {
      const html = page(tab.path);
      expect(html, tab.path).toContain('aria-label="Pages"');
      expect(html, tab.path).toContain('aria-label="On this page"');
    }
  });

  it("gives the Tutorials tab the Briefings layout instead: a mission-select grid, and no page tree", () => {
    const html = page("tutorials");
    expect(html).toContain('aria-label="Mission select"');
    expect(html).not.toContain('aria-label="Pages"');
  });

  it("has the Anim Testbed page under Utilities, with its screenshots beside it", () => {
    const html = page("utilities/anim-testbed");
    expect(html).toContain('<h2 id="the-spec">The spec</h2>');
    // The element kinds are a table, not a run of pipes: the site's MDX has no GFM tables.
    expect(html).toMatch(/<table class="fields">[\s\S]*<code>kill<\/code>/);
    expect(html).not.toContain("| Field |");
    const images = [...html.matchAll(/<img [^>]*src="(\/anim-testbed\/[^"]+)"/g)].map((m) => m[1]!);
    expect(images).toEqual(["/anim-testbed/attack.jpg", "/anim-testbed/move.jpg", "/anim-testbed/impact.jpg", "/anim-testbed/death.jpg", "/anim-testbed/voice.jpg"]);
    for (const image of images) expect(existsSync(new URL(image.slice(1), OUT)), image).toBe(true);
  });

  it("has the Debug Menu page under Utilities, which says it needs no install", () => {
    expect(page("utilities")).toContain('href="/utilities/debug-menu/"');
    const html = page("utilities/debug-menu");
    expect(html).toContain('<h2 id="the-spec">The spec</h2>');
    expect(html).toMatch(/<table class="fields">[\s\S]*<code>buttons<\/code>/);
    expect(html).toContain("nothing to install");
    for (const link of ["/tools/build_test_map/", "/skills/debug-menu/", "/tutorials/debug-menu/"]) expect(html).toContain(`href="${link}"`);
  });

  it("folds a long tool call's arguments to their first lines, with a link that opens the rest", () => {
    const html = page("tutorials/height-tuning");
    const call = /<div[^>]*data-tool-call="capture_shots"[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
    expect(call).toContain("<details");
    expect(call).toMatch(/\[…\] (<!-- -->)?\d+(<!-- -->)? more lines/);
    // Every Shot is still in the page, the folded ones too.
    expect(call).toContain("7. inverted crush 40%, 50-100%");
  });

  it("shows the height-tuning tutorial's Still Review page, with its screenshots beside it", () => {
    const images = [...page("tutorials/height-tuning").matchAll(/<img [^>]*src="(\/height-tuning\/[^"]+)"/g)].map((m) => m[1]!);
    expect(images).toEqual(["/height-tuning/page.jpg", "/height-tuning/crush25.jpg", "/height-tuning/inverted25.jpg", "/height-tuning/fold25-40.jpg"]);
    for (const image of images) expect(existsSync(new URL(image.slice(1), OUT)), image).toBe(true);
  });

  it("shows the still-review tutorial's Marks and round 2 screenshots", () => {
    const images = [...page("tutorials/still-review").matchAll(/<img [^>]*src="(\/still-review\/[^"]+)"/g)].map((m) => m[1]!);
    expect(images).toEqual(["/still-review/r1-mark.jpg", "/still-review/r1-shot.jpg", "/still-review/r2-shot.jpg"]);
    for (const image of images) expect(existsSync(new URL(image.slice(1), OUT)), image).toBe(true);
  });

  it("renders the repo's CHANGELOG.md as the Changelog page, linked from the page tree and the footer", () => {
    const changelog = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8");
    const latest = /^## (.+)$/m.exec(changelog)?.[1] ?? "";
    const html = page("changelog");
    expect(html).toContain('<h1>Changelog</h1>');
    expect(html).toContain(`<h2 id="${slugOf(latest)}">${latest}</h2>`);
    expect(html).toContain("<h3>Features</h3>");
    const tree = /<nav aria-label="Pages".*?<\/nav>/s.exec(page("install"))?.[0] ?? "";
    expect(tree).toContain('href="/changelog/"');
    const footer = /<footer.*?<\/footer>/s.exec(page(""))?.[0] ?? "";
    expect(footer).toContain('href="/changelog/"');
  });

  it("gives a hand-written page's headings ids, for on-this-page links", () => {
    expect(page("install")).toContain('<h2 id="from-a-checkout">From a checkout</h2>');
  });
});
