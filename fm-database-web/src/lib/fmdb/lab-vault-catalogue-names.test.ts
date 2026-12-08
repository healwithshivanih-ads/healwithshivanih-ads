import { describe, expect, it } from "vitest";
import { loadLabTestsCatalogueAction } from "@/lib/server-actions/clients";
import { catalogueBands, findCatalogueLabTest } from "./lab-vault";

// 8 Dec 2026, against the REAL catalogue: a report's "Ferritin" landed on the
// ferritin-iron-studies stub (its full_name was "Ferritin" and it sorts first),
// which has no range, so no band showed; creatinine had no entry at all.
describe("lab names land on the entry with the ranges", () => {
  it.each([
    ["Ferritin", "ferritin"],
    ["Serum Ferritin", "ferritin"],
    ["Creatinine", "creatinine"],
    ["Serum Creatinine", "creatinine"],
  ])("%s → %s", async (name, slug) => {
    const cat = await loadLabTestsCatalogueAction();
    expect(findCatalogueLabTest(name, cat)?.slug).toBe(slug);
  });

  it("a man's creatinine and ferritin get his own band; unknown sex gets none", async () => {
    const cat = await loadLabTestsCatalogueAction();
    const cr = findCatalogueLabTest("Creatinine", cat)!;
    expect(catalogueBands(cr, "M")).toMatchObject({ conventional_low: 0.74, conventional_high: 1.35, bySex: true });
    expect(catalogueBands(cr, "F")).toMatchObject({ conventional_low: 0.59, conventional_high: 1.04 });
    expect(catalogueBands(cr, "")).toMatchObject({ conventional_low: null, conventional_high: null });
    const fe = findCatalogueLabTest("Ferritin", cat)!;
    expect(catalogueBands(fe, "M")).toMatchObject({ conventional_low: 31, conventional_high: 409, fm_optimal_low: 70 });
  });
});
