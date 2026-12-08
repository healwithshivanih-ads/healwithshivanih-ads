import { describe, expect, it } from "vitest";
import { yourPortionLine } from "./recipe-portion";

// cl-911, 8 Dec 2026: a sheet read "3 eggs, serves 2" against a menu of 2 eggs.
describe("yourPortionLine: the menu's portion on the recipe sheet", () => {
  it("keeps a portion that names the food", () => {
    expect(yourPortionLine("Egg bhurji (2 eggs) + 1 phulka", "Egg bhurji")).toBe("2 eggs");
  });
  it("adds the dish when the portion is a bare amount", () => {
    expect(yourPortionLine("Chicken curry (~120 g) + rice (1 small bowl)", "Simple chicken curry")).toBe("Chicken curry, ~120 g");
    expect(yourPortionLine("Jowar bhakri (2) + palak dal (1 bowl)", "Palak dal")).toBe("palak dal, 1 bowl");
  });
  it("is silent when the menu names no portion for that dish", () => {
    expect(yourPortionLine("Moong dal khichdi", "Moong dal khichdi")).toBeUndefined();
    expect(yourPortionLine("Poha (1 bowl)", "Egg bhurji")).toBeUndefined();
  });
});
