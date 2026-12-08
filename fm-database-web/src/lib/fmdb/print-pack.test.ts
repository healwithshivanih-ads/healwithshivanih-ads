import { describe, expect, it } from "vitest";
import type { AppGrocery, AppWeekMenu } from "./client-app";
import { buildPrintPack, parseSections, parseWeek, printDays, swappedMeals } from "./print-pack";

const DOWS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function week(n: number, opts: { current?: boolean; today?: number } = {}): AppWeekMenu {
  return {
    week: n,
    current: !!opts.current,
    days: DOWS.map((dow, i) => ({
      dow,
      today: opts.today === i ? true : undefined,
      slots: [
        {
          slot: "Lunch",
          dish: `Dal fry (1 bowl) + roti, w${n} ${dow}`,
          recipe:
            i % 2 === 0
              ? {
                  title: "Dal fry",
                  ingredients: ["1 cup moong dal"],
                  method: ["Cook the dal."],
                  more: [{ title: "Whole-wheat roti", ingredients: ["1 cup atta"], method: ["Knead, roll, cook."] }],
                }
              : undefined,
        },
        { slot: "Evening snack", dish: "Pomegranate seeds (small bowl)" },
      ],
    })),
  };
}

describe("print pack", () => {
  it("prints the same seven days the app attaches recipes to, across the week break", () => {
    const menus = [week(1, { current: true, today: 4 }), week(2)];
    const picked = printDays(menus);
    expect(picked).toHaveLength(7);
    expect(picked[0]).toEqual({ wi: 0, di: 4 }); // Friday of week 1
    expect(picked[6]).toEqual({ wi: 1, di: 3 }); // Thursday of week 2
  });

  it("starts at the first day before the plan has begun", () => {
    expect(printDays([week(1, { current: true })])[0]).toEqual({ wi: 0, di: 0 });
  });

  it("collects each recipe once, including the meal's other dishes", () => {
    const pack = buildPrintPack([week(1, { current: true, today: 0 })], null);
    expect(pack.recipes.map((r) => r.title)).toEqual(["Dal fry", "Whole-wheat roti"]);
    expect(pack.days).toHaveLength(7);
    expect(pack.days[0].slots[1].dish).toBe("Pomegranate seeds (small bowl)");
  });

  it("gives each menu week the printed days touch its own shop, staples apart", () => {
    const grocery: AppGrocery = {
      weeks: [
        { week: 1, items: [
          { item: "Moong dal", qty: "500 g", category: "Dals & legumes" },
          { item: "Jeera", category: "Spices & masala", staple: true },
        ] },
        { week: 2, items: [
          { item: "Moong dal", qty: "500 g", category: "Dals & legumes" },
          { item: "Guava", qty: "4", category: "Vegetables & fresh" },
        ] },
        { week: 3, items: [{ item: "Paneer", category: "Dairy" }] },
      ],
    };
    const pack = buildPrintPack([week(1, { current: true, today: 3 }), week(2), week(3)], grocery);
    expect(pack.weeks).toEqual([1, 2]);
    // Never blended: week 2 keeps its own moong dal, and week 3 is not printed.
    expect(pack.shops.map((s) => s.week)).toEqual([1, 2]);
    expect(pack.shops[0].grocery).toEqual([{ category: "Dals & legumes", items: [{ item: "Moong dal", qty: "500 g" }] }]);
    expect(pack.shops[0].staples).toEqual([{ item: "Jeera" }]);
    expect(pack.shops[1].grocery).toEqual([
      { category: "Dals & legumes", items: [{ item: "Moong dal", qty: "500 g" }] },
      { category: "Vegetables & fresh", items: [{ item: "Guava", qty: "4" }] },
    ]);
    expect(pack.shops[1].staples).toEqual([]);
    expect(pack.shops[0].span).toMatch(/^Mon.* to Sun/);
  });

  it("prints a whole menu week when one is asked for, with that week's shopping", () => {
    const menus = [week(1, { current: true, today: 4 }), week(2)];
    expect(printDays(menus, 2)).toEqual([0, 1, 2, 3, 4, 5, 6].map((di) => ({ wi: 1, di })));
    const grocery: AppGrocery = {
      weeks: [
        { week: 1, items: [{ item: "Moong dal", category: "Dals & legumes" }] },
        { week: 2, items: [{ item: "Guava", category: "Vegetables & fresh" }] },
      ],
    };
    const pack = buildPrintPack(menus, grocery, 1);
    expect(pack.days.map((d) => d.dow)).toEqual(DOWS);
    expect(pack.weeks).toEqual([1]);
    expect(pack.shops).toHaveLength(1);
    expect(pack.shops[0].grocery).toEqual([{ category: "Dals & legumes", items: [{ item: "Moong dal" }] }]);
  });

  it("lists what each swapped meal needs, for the weeks being shopped for", () => {
    const menus = [week(1, { current: true, today: 0 }), week(2)];
    const s = menus[1].days[2].slots[0];
    Object.assign(s, {
      planDish: s.dish,
      dish: "Rajma chawal",
      recipe: { title: "Rajma", ingredients: ["1 cup rajma", "salt"], method: ["Soak, cook."], more: [{ title: "Rice", ingredients: ["1 cup rice", "salt"], method: ["Boil."] }] },
    });
    expect(swappedMeals(menus, [1])).toEqual([]);
    expect(swappedMeals(menus, [2])).toEqual([
      { week: 2, dow: "Wed", slot: "Lunch", dish: "Rajma chawal", planDish: "Dal fry (1 bowl) + roti, w2 Wed", items: ["1 cup rajma", "salt (×2)", "1 cup rice"] },
    ]);
    expect(buildPrintPack(menus, null, 2).swaps).toHaveLength(1);
    expect(buildPrintPack(menus, null, 1).swaps).toHaveLength(0);
  });

  it("reads which week to print: only one the client has", () => {
    const menus = [week(1, { current: true }), week(2)];
    expect(parseWeek("2", menus)).toBe(2);
    expect(parseWeek("3", menus)).toBeNull();
    expect(parseWeek(undefined, menus)).toBeNull();
  });

  it("reads which sections to print", () => {
    expect(parseSections(undefined)).toEqual(["menu", "recipes", "grocery"]);
    expect(parseSections("grocery")).toEqual(["grocery"]);
    expect(parseSections("grocery,menu")).toEqual(["menu", "grocery"]);
    expect(parseSections("nonsense")).toEqual(["menu", "recipes", "grocery"]);
    // The print page's "Everything" button.
    expect(parseSections("all")).toEqual(["menu", "recipes", "grocery"]);
  });
});
