import { describe, expect, it } from "vitest";
import type { CatalogueLabRange } from "@/lib/server-actions/clients";
import { findCatalogueLabTest } from "./lab-vault";

const t = (slug: string, keys: string[], low: number | null, high: number | null) =>
  ({ slug, display_name: slug, match_keys: keys, conventional_low: low, conventional_high: high }) as unknown as CatalogueLabRange;

const catalogue = [
  t("triglycerides", ["triglycerides", "trig", "trigs"], 0, 150),
  t("hdl", ["hdl", "hdl cholesterol"], 40, 60),
  t("tg-hdl-ratio", ["tg/hdl ratio", "triglyceride hdl ratio"], 0, 3),
];

describe("a ratio marker never lands on one of its parts (cl-911)", () => {
  it("'Trig/HDL Ratio' does not read as Triglycerides", () => {
    expect(findCatalogueLabTest("Trig/HDL Ratio", catalogue, { value: 1.45 })?.slug).not.toBe("triglycerides");
  });
  it("the plain markers still match", () => {
    expect(findCatalogueLabTest("Triglycerides, serum", catalogue, { value: 82.7 })?.slug).toBe("triglycerides");
    expect(findCatalogueLabTest("HDL Cholesterol - Direct", catalogue, { value: 48 })?.slug).toBe("hdl");
  });
});
