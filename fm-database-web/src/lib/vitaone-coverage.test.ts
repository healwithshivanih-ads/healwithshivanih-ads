/**
 * VitaOne buy-link coverage guardrail (chip + Monday email).
 *
 *  1. The rules: which Reorder destinations count as leaks. The 6 Dec 2026
 *     case is pinned — an iHerb entry whose `covers` exactly equals the plan
 *     slug outscored a VitaOne product and every prescription went to iHerb.
 *  2. ACCEPTED_GAPS is one list in two files (TS + Python): pinned equal.
 *  3. Parity: a throwaway plans root run through the real server action AND
 *     scripts/audit-vitaone-covers.py --json must give the same leaks — and
 *     neither may read a lapsed, archived or international client's plan.
 */
import { describe, it, expect, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { PY_TEST_TIMEOUT_MS, TEST_PYTHON } from "./fmdb/test-python";
import { ACCEPTED_GAPS, findCoverageLeaks, urlSource, type CoveragePlan } from "./vitaone-coverage";
import type { LinksFile } from "./server-actions/supplement-links-match";

const SCRIPT = path.resolve(__dirname, "../../scripts/audit-vitaone-covers.py");

const LINKS: LinksFile = {
  // The 6 Dec 2026 shape: exact covers on iHerb, VitaOne only a loose name match.
  zinc_glycinate_iherb: {
    display_name: "Zinc Bisglycinate (iHerb)",
    url: "https://www.iherb.com/pr/zinc?rcode=WNB6015",
    source: "iherb",
    covers: ["zinc-bisglycinate"],
  },
  vitaone_zinc_bisglycinate_complex: {
    display_name: "Zinc Complex",
    url: "https://vitaone.in/products/zinc?ref=vita13720sh",
    source: "vitaone",
  },
  vitaone_magnesium: {
    display_name: "Magnesium Bisglycinate",
    url: "https://vitaone.in/products/mag?ref=vita13720sh",
    source: "vitaone",
    covers: ["magnesium-glycinate"],
  },
  fmn_selenium: {
    display_name: "Selenium",
    url: "https://fmnutrition.in/products/selenium?ref=1082",
    source: "fmnutrition",
    covers: ["selenium"],
  },
  psyllium_amazon: {
    display_name: "Psyllium Husk",
    url: "https://amzn.to/abc",
    source: "amazon",
    covers: ["psyllium-husk"],
  },
  fmn_taurine: {
    display_name: "Taurine",
    url: "https://fmnutrition.in/products/taurine?ref=1082",
    source: "fmnutrition",
    covers: ["taurine"],
  },
};

const rows = (...slugs: (string | Record<string, unknown>)[]): CoveragePlan["supplement_protocol"] =>
  slugs.map((s) => (typeof s === "string" ? { supplement_slug: s } : s));

describe("findCoverageLeaks — what counts as a leak", () => {
  it("flags the exact-covers iHerb entry that beats a loose VitaOne match", () => {
    const leaks = findCoverageLeaks(LINKS, [{ slug: "p1", supplement_protocol: rows("zinc-bisglycinate") }]);
    expect(leaks).toEqual([{ slug: "zinc-bisglycinate", source: "iherb", plans: 1, pinned: false }]);
  });

  it("flags FM Nutrition and Amazon resolutions, not VitaOne ones", () => {
    const leaks = findCoverageLeaks(LINKS, [
      { slug: "p1", supplement_protocol: rows("selenium", "psyllium-husk", "magnesium-glycinate") },
    ]);
    expect(leaks.map((l) => [l.slug, l.source])).toEqual([
      ["psyllium-husk", "amazon"],
      ["selenium", "fmnutrition"],
    ]);
  });

  it("a per-plan buy_link pinned to VitaOne or FM Nutrition is not a leak", () => {
    const leaks = findCoverageLeaks(LINKS, [
      {
        slug: "p1",
        supplement_protocol: rows(
          { supplement_slug: "zinc-bisglycinate", buy_link: "https://vitaone.in/products/gastro-zinc?ref=vita13720sh" },
          { supplement_slug: "psyllium-husk", buy_link: "https://www.fmnutrition.in/products/x?ref=1082" },
        ),
      },
    ]);
    expect(leaks).toEqual([]);
  });

  it("a per-plan buy_link pinned elsewhere IS a leak, marked pinned", () => {
    const leaks = findCoverageLeaks(LINKS, [
      {
        slug: "p1",
        // Pinned to Amazon although the catalogue would have picked VitaOne.
        supplement_protocol: rows({ supplement_slug: "magnesium-glycinate", buy_link: "https://amzn.to/xyz" }),
      },
    ]);
    expect(leaks).toEqual([{ slug: "magnesium-glycinate", source: "amazon", plans: 1, pinned: true }]);
  });

  it("skips no_buy_link rows, unmatched slugs and accepted gaps", () => {
    expect(ACCEPTED_GAPS.has("taurine")).toBe(true);
    const leaks = findCoverageLeaks(LINKS, [
      {
        slug: "p1",
        supplement_protocol: rows(
          { supplement_slug: "selenium", no_buy_link: true },
          "something-nobody-stocks",
          "taurine",
        ),
      },
    ]);
    expect(leaks).toEqual([]);
  });

  it("counts plans, not rows, and sorts by plan count", () => {
    const leaks = findCoverageLeaks(LINKS, [
      { slug: "p1", supplement_protocol: rows("selenium", "selenium", "zinc-bisglycinate") },
      { slug: "p2", supplement_protocol: rows("selenium") },
    ]);
    expect(leaks.map((l) => [l.slug, l.plans])).toEqual([
      ["selenium", 2],
      ["zinc-bisglycinate", 1],
    ]);
  });

  it("classifies pinned URLs by retailer", () => {
    expect(urlSource("https://amzn.to/x")).toBe("amazon");
    expect(urlSource("https://www.amazon.in/dp/x")).toBe("amazon");
    expect(urlSource("https://www.iherb.com/pr/x")).toBe("iherb");
    expect(urlSource("https://nutrabay.com/x")).toBe("other");
  });
});

describe("ACCEPTED_GAPS — one list in two files", () => {
  it("matches the Python twin exactly", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    const block = src.match(/^ACCEPTED_GAPS = \{([\s\S]*?)^\}/m)?.[1] ?? "";
    const py = new Set([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    expect([...py].sort()).toEqual([...ACCEPTED_GAPS].sort());
  });
});

// ── parity: real server action vs the Python script, same throwaway root ──────

const ymd = (offsetDays: number) => {
  const d = new Date(Date.now() + 5.5 * 3_600_000);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

describe("parity with scripts/audit-vitaone-covers.py", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-vitaone-cov-"));
  const prevRoot = process.env.FMDB_PLANS_DIR;
  afterAll(() => {
    if (prevRoot === undefined) delete process.env.FMDB_PLANS_DIR;
    else process.env.FMDB_PLANS_DIR = prevRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const write = (rel: string, doc: unknown) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, yaml.dump(doc));
  };
  const plan = (slug: string, client_id: string, start: string, protocol: unknown[]) => ({
    slug,
    client_id,
    status: "published",
    plan_period_start: start,
    plan_period_weeks: 12,
    supplement_protocol: protocol,
  });

  write("supplement_links.yaml", LINKS);
  // In care, India: the only plan that may be read.
  write("clients/cl-1/client.yaml", { client_id: "cl-1", display_name: "A", engagement_status: "signed_up", intake_date: ymd(-30) });
  write("published/a-plan-1.yaml", plan("a-plan-1", "cl-1", ymd(-14), [
    { supplement_slug: "zinc-bisglycinate" },
    { supplement_slug: "selenium" },
    { supplement_slug: "psyllium-husk", buy_link: "https://www.amazon.in/dp/x" },
    { supplement_slug: "magnesium-glycinate" },
  ]));
  // Lapsed: plan still in published/ forever — must not be read.
  write("clients/cl-2/client.yaml", { client_id: "cl-2", display_name: "B", engagement_status: "lapsed", lapsed_on: ymd(-100), intake_date: ymd(-300) });
  write("published/b-plan-1.yaml", plan("b-plan-1", "cl-2", ymd(-200), [{ supplement_slug: "selenium" }, { supplement_slug: "psyllium-husk" }]));
  // International, in care: iHerb is right for them.
  write("clients/cl-3/client.yaml", { client_id: "cl-3", display_name: "C", engagement_status: "signed_up", country: "USA", intake_date: ymd(-30) });
  write("published/c-plan-1.yaml", plan("c-plan-1", "cl-3", ymd(-14), [{ supplement_slug: "zinc-bisglycinate" }]));
  // Archived.
  write("clients/cl-4/client.yaml", { client_id: "cl-4", display_name: "D", engagement_status: "signed_up", archived: true, intake_date: ymd(-30) });
  write("published/d-plan-1.yaml", plan("d-plan-1", "cl-4", ymd(-14), [{ supplement_slug: "zinc-bisglycinate" }]));

  it(
    "the chip and the Monday email agree, and read only the in-care India plan",
    async () => {
      process.env.FMDB_PLANS_DIR = root;
      const { getVitaoneCoverageStatus } = await import("@/app/vitaone-coverage-action");
      const ts = await getVitaoneCoverageStatus();

      const py = JSON.parse(
        execFileSync(TEST_PYTHON, [SCRIPT, "--json"], {
          env: { ...process.env, FMDB_PLANS_DIR: root },
          encoding: "utf8",
        }),
      );

      const expected = [
        { slug: "psyllium-husk", source: "amazon", plans: 1, pinned: true },
        { slug: "selenium", source: "fmnutrition", plans: 1, pinned: false },
        { slug: "zinc-bisglycinate", source: "iherb", plans: 1, pinned: false },
      ];
      expect(ts.leakItems).toEqual(expected);
      expect(py).toEqual(expected);
    },
    PY_TEST_TIMEOUT_MS,
  );
});
