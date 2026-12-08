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

describe("the words after 'no' are what to leave out (cl-911, 8 Dec 2026)", () => {
  it("'plain dry-roasted chana, no salt or chaat masala' is still the plain chana", () => {
    const m = mealMacros([{ title: "plain dry-roasted chana, no salt or chaat masala", portion: "small handful" }], lookup, plain);
    expect(m?.carbs_g).toBe(13);
  });
  it("a dish that really is masala, said plainly, keeps the recipe", () => {
    const m = mealMacros([{ title: "plain masala roasted chana", portion: "1 bowl" }], lookup, plain);
    expect(m?.carbs_g).toBe(111);
  });
});

describe("'X with 2 tbsp Y' is two foods (cl-911, 8 Dec 2026)", () => {
  const p2 = buildPlainFoodLookup({
    curd: { category: "dairy", aliases: ["curd", "dahi"], per_100g: { protein_g: 3, carbs_g: 4, fat_g: 4, fibre_g: 0 } },
    flaxseed: { category: "nut_seed", aliases: ["flaxseed", "ground flaxseed", "alsi"], per_100g: { protein_g: 18, carbs_g: 29, fat_g: 42, fibre_g: 27 } },
  });
  const none = buildMacroLookup([]);
  it("curd at the bowl, flaxseed at two spoons — not a bowl of flaxseed", () => {
    const m = mealMacros([{ title: "plain curd with 2 tbsp ground flaxseed (alsi)", portion: "1 bowl, no salt" }], none, p2);
    // 150 g curd (6 g fat) + 18 g flaxseed (7.6 g fat)
    expect(m?.fat_g).toBe(14);
    expect(m?.fibre_g).toBe(5);
    expect(m?.complete).toBe(true);
  });
  it("teaspoons and words count too", () => {
    const m = mealMacros([{ title: "curd with one tsp flaxseed", portion: "1 bowl" }], none, p2);
    expect(m?.fat_g).toBe(7); // 6 + 1.26
  });
});

describe("'small bowl, ~4 tbsp' is one small bowl (cl-911, 8 Dec 2026)", () => {
  const p3 = buildPlainFoodLookup({
    pomegranate: { category: "fruit", aliases: ["pomegranate seeds"], per_100g: { protein_g: 1.7, carbs_g: 18.7, fat_g: 1.2, fibre_g: 4 } },
  });
  it("84 g of pomegranate, not 336 g", () => {
    const m = mealMacros([{ title: "Pomegranate seeds", portion: "small bowl, ~4 tbsp" }], buildMacroLookup([]), p3);
    expect(m?.carbs_g).toBe(16);
  });
});
