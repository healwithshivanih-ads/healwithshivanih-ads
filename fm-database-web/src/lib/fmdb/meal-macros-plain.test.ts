import { describe, expect, it } from "vitest";
import { buildMacroLookup, mealMacros } from "./meal-macros";
import { buildPlainFoodLookup } from "./plain-foods";

// cl-911, 8 Dec 2026: "plain dry-roasted chana (a small handful)" matched the
// masala-roasted-chana recipe and counted a whole serving: 111 g carbs.
const lookup = buildMacroLookup([
  { title: "Masala roasted chana", aliases: ["roasted chana"], macros: { protein_g: 30, carbs_g: 111, fat_g: 10, fibre_g: 25 }, portion: null },
]);
const plain = buildPlainFoodLookup({
  chickpeas: { category: "dal_legume", aliases: ["chana", "kabuli chana"], per_100g: { protein_g: 20, carbs_g: 60, fat_g: 6, fibre_g: 17 } },
});

describe("a plain snack is never counted as the seasoned recipe", () => {
  it("plain dry-roasted chana, a small handful → about 21 g of chana", () => {
    const m = mealMacros([{ title: "Plain dry-roasted chana", portion: "a small handful" }], lookup, plain);
    expect(m?.carbs_g).toBe(13);
    expect(m?.protein_g).toBe(4);
  });
  it("the seasoned dish still uses its recipe", () => {
    const m = mealMacros([{ title: "Roasted chana", portion: "1 bowl" }], lookup, plain);
    expect(m?.carbs_g).toBe(111);
  });
});
