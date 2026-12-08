/**
 * Paper pages under /app/<token> must escape the app's fixed full-screen frame
 * (.ochre-stage), or the browser prints ONE screenful: a client's whole week
 * came out as "2 pages, one blank" on an iPhone (8 Dec 2026). Any page that
 * styles itself for paper (an `@page` rule) must render <PrintFrameRelease />.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRINT_FRAME_CSS } from "./print-frame";

const APP_DIR = path.join(process.cwd(), "src/app/app/[token]");

function pageFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return pageFiles(p);
    return e.name === "page.tsx" ? [p] : [];
  });
}

describe("paper pages release the app frame", () => {
  const paper = pageFiles(APP_DIR).filter((f) => fs.readFileSync(f, "utf8").includes("@page"));

  it("finds the known paper pages", () => {
    const names = paper.map((f) => path.relative(APP_DIR, f)).sort();
    expect(names).toEqual(expect.arrayContaining(["keepsake/page.tsx", "kitchen-sheet/page.tsx", "print/page.tsx"]));
  });

  it.each(paper.map((f) => [path.relative(APP_DIR, f), f]))("%s renders <PrintFrameRelease />", (_name, file) => {
    expect(fs.readFileSync(file, "utf8")).toMatch(/<PrintFrameRelease\s*\/>/);
  });

  it("turns the fixed, clipping frame back into normal flow", () => {
    expect(PRINT_FRAME_CSS).toMatch(/\.ochre-stage\s*\{[^}]*position:\s*static\s*!important/);
    expect(PRINT_FRAME_CSS).toMatch(/\.ochre-stage\s*\{[^}]*overflow:\s*visible\s*!important/);
  });
});
