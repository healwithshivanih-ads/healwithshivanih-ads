import { describe, expect, it } from "vitest";
import type { CatalogueLabRange } from "@/lib/server-actions/clients";
import { buildLabVault, catalogueBands, findCatalogueLabTest, markerSystem, sexKey, unitScale, type LabSnapshot } from "./lab-vault";
import { rangeTag, releasedResults } from "./released-results";

// cl-911 review, 8 Dec 2026: grouping, units and sex-specific bands.

describe("markerSystem files blood markers where they belong", () => {
  it.each([
    ["Urea", "Kidney"],
    ["AST", "Liver"],
    ["WBC", "Blood Count"],
    ["Bilirubin", "Liver"],
  ])("%s → %s", (name, system) => {
    expect(markerSystem(name).system).toBe(system);
  });
  it("urine and stool markers still file there when their name says so", () => {
    expect(markerSystem("Urine Bilirubin").system).toBe("Urine");
    expect(markerSystem("Stool Occult Blood").system).toBe("Stool");
  });
});

const t = (slug: string, keys: string[], units: string, low: number | null, high: number | null, extra: Partial<CatalogueLabRange> = {}) =>
  ({ slug, display_name: slug, match_keys: keys, units, conventional_low: low, conventional_high: high, ...extra }) as unknown as CatalogueLabRange;

const catalogue = [
  t("eosinophils-percent", ["eosinophils", "eosinophils %"], "%", 1, 6),
  t("eosinophils-absolute", ["eosinophils absolute count", "eosinophil"], "cells/µL", 30, 350),
  t("uacr", ["uacr", "urine albumin creatinine ratio"], "mg/g", 0, 30),
  t("hematocrit", ["hematocrit", "pcv"], "%", 36, 46, {
    ranges_by_sex: { female: { conventional_low: 36, conventional_high: 46 }, male: { conventional_low: 40, conventional_high: 50 } },
  }),
  t("uric-acid", ["uric acid"], "mg/dL", null, null, { ranges_by_sex: { male: { conventional_low: 3.5, conventional_high: 7.2 } } }),
];

describe("units", () => {
  it("µg/mg is mg/g; ×10³/µL is a thousand cells/µL", () => {
    expect(unitScale("µg/mg", "mg/g")).toBe(1);
    expect(unitScale("X 10³/µL", "cells/µL")).toBe(1 / 1000);
    expect(unitScale("mg/dL", "mmol/L")).toBeNull();
  });
  it("the absolute eosinophil count lands on the absolute entry, not the %", () => {
    expect(findCatalogueLabTest("Eosinophils - Absolute Count", catalogue, { value: 1, unit: "X 10³/µL" })?.slug).toBe("eosinophils-absolute");
  });
});

const snap = (vals: [string, string, string][]): LabSnapshot[] =>
  [{ date: "2026-11-01", lab_values: vals.map(([test_name, value, unit]) => ({ test_name, value, unit })) }] as unknown as LabSnapshot[];

describe("sex-specific bands", () => {
  it("reads client.sex", () => {
    expect(sexKey("M")).toBe("male");
    expect(sexKey("Female")).toBe("female");
    expect(sexKey("")).toBeNull();
  });
  it("a man's haematocrit 47.3% is within his band, not above the female one", () => {
    const v = buildLabVault(snap([["Hematocrit", "47.3", "%"]]), catalogue, {}, { mode: "plan", sex: "M" });
    const m = v.groups.flatMap((g) => g.markers)[0];
    expect(m.conventional).toMatchObject({ low: 40, high: 50 });
    expect(rangeTag(m)).toBe("within");
  });
  it("no band for the client's sex, or sex unknown → no range, never the other sex's", () => {
    const f = buildLabVault(snap([["Uric Acid", "6.5", "mg/dL"]]), catalogue, {}, { mode: "plan", sex: "F" });
    expect(rangeTag(f.groups.flatMap((g) => g.markers)[0])).toBe("none");
    expect(catalogueBands(catalogue[3], "").conventional_low).toBeNull();
  });
  it("UACR in µg/mg compares against mg/g; an unmatched-unit row prints no range", () => {
    const v = buildLabVault(snap([["UACR", "12", "µg/mg"], ["Eosinophils - Absolute Count", "1", "X 10³/µL"]]), catalogue, {}, { mode: "plan", sex: "M" });
    const ms = v.groups.flatMap((g) => g.markers);
    expect(rangeTag(ms.find((m) => m.key === "uacr")!)).toBe("within");
    const eos = ms.find((m) => m.key === "eosinophils-absolute")!;
    expect(eos.conventional).toMatchObject({ low: 0.03, high: 0.35 });
    expect(rangeTag(eos)).toBe("above");
    const rr = releasedResults({ results_shared_on: "2026-12-01" }, { ...v, groups: [{ system: "X", icon: "", markers: [{ ...eos, unitMismatch: true }] }] });
    expect(rr?.groups[0].rows[0]).toMatchObject({ tag: "none", range: "" });
  });
});
