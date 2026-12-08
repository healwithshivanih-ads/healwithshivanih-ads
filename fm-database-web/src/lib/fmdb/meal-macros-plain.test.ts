import { describe, expect, it } from "vitest";
import { buildMacroLookup, mealKcal, mealMacros, splitSpoonAddOn } from "./meal-macros";
import { estimateComponentKcal } from "./calorie-estimate";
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

describe("portions the menu-grams sweep found read wrong (8 Dec 2026)", () => {
  const p4 = buildPlainFoodLookup({
    "millet-foxtail": { category: "grain", basis: "dry", aliases: ["foxtail millet"], per_100g: { protein_g: 12, carbs_g: 60, fat_g: 4, fibre_g: 8 } },
    makhana: { category: "nut_seed", basis: "dry", aliases: ["makhana"], per_100g: { protein_g: 9.7, carbs_g: 76.9, fat_g: 0.1, fibre_g: 14.5 }, density: { g_per_cup: 14 } },
    banana: { category: "fruit", aliases: ["banana"], per_100g: { protein_g: 1.1, carbs_g: 23, fat_g: 0.3, fibre_g: 2.6 } },
    milk: { category: "dairy", aliases: ["milk"], per_100g: { protein_g: 3.2, carbs_g: 4.8, fat_g: 3.5, fibre_g: 0 } },
  });
  const none = buildMacroLookup([]);
  it("a cooked cup of a dry grain is 45 g of the grain, not 150 g", () => {
    expect(mealMacros([{ title: "foxtail millet cooked soft", portion: "1 cup" }], none, p4)?.carbs_g).toBe(27);
  });
  it("a cup of makhana is the table's 14 g", () => {
    expect(mealMacros([{ title: "Roasted makhana", portion: "1 cup" }], none, p4)?.carbs_g).toBe(11);
  });
  it("'1 medium' banana is one banana", () => {
    expect(mealMacros([{ title: "Banana", portion: "1 medium" }], none, p4)?.carbs_g).toBe(23);
  });
  it("'250 ml' milk is a glass and a quarter", () => {
    expect(mealMacros([{ title: "milk", portion: "250 ml" }], none, p4)?.protein_g).toBe(8);
  });
  it("'150 g tofu + 1 cup' is the cup, not 150 cups", () => {
    const lk = buildMacroLookup([{ title: "Tofu & capsicum sabzi", macros: { protein_g: 15, carbs_g: 8, fat_g: 10, fibre_g: 3 }, portion: { qty: 1, unit: "bowl" } }]);
    expect(mealMacros([{ title: "Tofu & capsicum sabzi", portion: "150 g tofu + 1 cup" }], lk, p4)?.carbs_g).toBe(8);
  });
});

describe("'2 eggs' is a count; '120 g' is not", () => {
  it("reads counts of a named food as pieces", async () => {
    const { menuPortion } = await import("./recipe-portion");
    expect(menuPortion("2 eggs")).toEqual({ qty: 2, unit: "piece" });
    expect(menuPortion("3 rotis")).toEqual({ qty: 3, unit: "piece" });
    expect(menuPortion("120 g")).toBeNull();
    expect(menuPortion("60 gm paneer")).toBeNull();
  });
});

describe("the food is what comes before 'with'", () => {
  it("palak raita with sesame seeds is not 72 g of sesame", () => {
    const p5 = buildPlainFoodLookup({
      "sesame-seeds": { category: "nut_seed", aliases: ["sesame seeds"], per_100g: { protein_g: 18, carbs_g: 23, fat_g: 50, fibre_g: 12 } },
    });
    expect(mealMacros([{ title: "palak raita with sesame seeds", portion: "1/2 cup" }], buildMacroLookup([]), p5)).toBeNull();
  });
});

describe("meal calories are scaled like its grams (cl-911, 8 Dec 2026)", () => {
  const p6 = buildPlainFoodLookup({
    banana: { category: "fruit", aliases: ["banana"], per_100g: { kcal: 89, protein_g: 1.1, carbs_g: 23, fat_g: 0.3, fibre_g: 2.6 } },
  });
  const lk = buildMacroLookup([
    { title: "Dal fry", macros: { protein_g: 9, carbs_g: 25, fat_g: 6, fibre_g: 6 }, kcal: 200, portion: { qty: 1, unit: "bowl" } },
  ]);
  const table = () => 70;
  it("a recipe's kcal follows the menu's portion", () => {
    expect(mealKcal([{ title: "Dal fry", portion: "1 small bowl" }], lk, p6, table)).toBe(140);
  });
  it("a plain food counts its own weight", () => {
    expect(mealKcal([{ title: "Banana", portion: "1 medium" }], lk, p6, table)).toBe(89);
  });
  it("only what can't be placed falls back to the table", () => {
    expect(mealKcal([{ title: "Mystery curry", portion: "1 bowl" }], lk, p6, table)).toBe(70);
    expect(mealKcal([{ title: "turmeric", portion: "1 pinch" }], lk, p6, table)).toBe(0);
  });
});

describe("outliers the calorie sweep found (8 Dec 2026)", () => {
  const p7 = buildPlainFoodLookup({
    almonds: { category: "nut_seed", aliases: ["almond", "almonds"], density: { g_per_cup: 143 }, per_100g: { kcal: 579, protein_g: 21, carbs_g: 22, fat_g: 50, fibre_g: 12 } },
    "coconut-fresh": { category: "nut_seed", aliases: ["coconut"], per_100g: { kcal: 354, protein_g: 3.3, carbs_g: 15, fat_g: 33, fibre_g: 9 } },
  });
  it("almond milk is a drink, not a cup of almonds", () => {
    expect(p7("Soaked fresh almond milk warm", "1 cup")).toBeNull();
    expect(p7("Almonds", "1 cup")?.kcal).toBeGreaterThan(700);
  });
  it("a piece of coconut is a piece of the flesh", () => {
    const k = p7("fresh coconut piece", "1 small piece")?.kcal ?? 0;
    expect(k).toBeGreaterThan(40);
    expect(k).toBeLessThan(100);
  });
});

describe("'tea and biscuit (1 cup + 2 biscuits)' is two foods (cl-014, 8 Dec 2026)", () => {
  it("splits only when the second portion names the second food", () => {
    expect(splitSpoonAddOn({ title: "Morning tea and biscuit", portion: "1 cup + 2 biscuits" })).toEqual([
      { title: "Morning tea", portion: "1 cup" },
      { title: "biscuit", portion: "2 biscuits" },
    ]);
    const paneer = { title: "Paneer and sprouted chana sabzi", portion: "150 g paneer + 1 cup" };
    expect(splitSpoonAddOn(paneer)).toEqual([paneer]);
  });
  it("counts the biscuits", () => {
    const k = mealKcal([{ title: "Morning tea and biscuit", portion: "1 cup + 2 biscuits" }], buildMacroLookup([]), undefined, (raw) =>
      estimateComponentKcal(raw),
    );
    expect(k).toBe(85);
  });
});
