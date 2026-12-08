import { describe, expect, it } from "vitest";
import type { GroceryItem } from "./client-app";
import { addQty, mergeGroceryLines, parseQty } from "./grocery-merge";

const g = (item: string, qty?: string, extra: Partial<GroceryItem> = {}): GroceryItem => ({
  item,
  category: "Other",
  ...(qty ? { qty } : {}),
  ...extra,
});

describe("mergeGroceryLines", () => {
  it("puts the same food named twice on one line, amounts added (cl-911's dahi)", () => {
    const out = mergeGroceryLines([
      g("Dahi (Plain yoghurt)", "400 g", { category: "Dairy", staple: true, for: ["Raita"] }),
      g("Tamatar (Tomatoes, fresh)", "1.5 kg", { category: "Vegetables & fresh" }),
      g("Dahi (Plain yogurt/curd)", "1.2 kg", { category: "Dairy", for: ["Kadhi"] }),
    ]);
    expect(out.map((x) => x.item)).toEqual(["Dahi (Plain yoghurt)", "Tamatar (Tomatoes, fresh)"]);
    expect(out[0]).toMatchObject({ qty: "1.6 kg", staple: false, for: ["Raita", "Kadhi"] });
  });

  it("matches a Hindi name to its English one through the bracket", () => {
    const out = mergeGroceryLines([g("Ande (Eggs)", "6", { category: "Dairy" }), g("Eggs", "6 pieces")]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ item: "Ande (Eggs)", qty: "12", category: "Dairy" });
  });

  it("keeps different foods that share a word apart", () => {
    const items = [
      g("Methi (Fenugreek leaves, fresh)", "1 kg"),
      g("Methi seeds (Fenugreek seeds)", "25 g"),
      g("Chana (Dry-roasted unsalted)", "100 g"),
      g("Kabuli chana (Whole chickpeas, dried)", "250 g"),
      g("Dhania (Coriander leaves, fresh)", "200 g"),
      g("Dhania powder (Coriander powder)", "50 g"),
      g("Nariyal (Fresh coconut)", "300 g"),
      g("Nariyal tel (Coconut oil)", "500 ml"),
      g("French beans (fresh)", "300 g"),
      g("Matar (Fresh peas)", "300 g"),
    ];
    expect(mergeGroceryLines(items)).toHaveLength(items.length);
  });

  it("keeps amounts it cannot add side by side", () => {
    expect(addQty("1 bunch", "200 g")).toBe("1 bunch + 200 g");
    expect(addQty("50 g", "small replenish")).toBe("50 g + small replenish");
    expect(addQty(undefined, "2")).toBe("2");
  });

  it("adds within a kind of unit and says it plainly", () => {
    expect(addQty("600 g", "400 g")).toBe("1 kg");
    expect(addQty("500 ml", "1 litre")).toBe("1.5 litres");
    expect(addQty("150 g (12-15 pieces)", "100 g")).toBe("250 g");
    expect(parseQty("2 tbsp")).toBeNull();
  });

  it("does not change the stored items", () => {
    const a = g("Dahi", "400 g", { for: ["x"] });
    mergeGroceryLines([a, g("Dahi", "100 g", { for: ["y"] })]);
    expect(a).toEqual(g("Dahi", "400 g", { for: ["x"] }));
  });
});
