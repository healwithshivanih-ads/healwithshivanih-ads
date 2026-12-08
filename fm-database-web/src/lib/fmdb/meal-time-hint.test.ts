import { describe, expect, it } from "vitest";
import { planMealTime } from "./meal-time-hint";

describe("planMealTime: the plan's clock time wins over the generic hint (cl-911)", () => {
  it("reads the plan's phrase", () => {
    expect(planMealTime("You start work at 3 or 4am, so have a proper breakfast by 7 or 8am", "breakfast")).toBe("Breakfast by 7 or 8am");
    expect(planMealTime("3 meals, no snacking. Breakfast 8-9am, Lunch 1-2pm, Dinner by 7pm.", "dinner")).toBe("Dinner by 7pm");
    expect(planMealTime("Breakfast by 8 am; lunch (main meal) by 12–1 pm", "lunch")).toBe("Lunch by 12–1 pm");
  });
  it("null when the plan names no time for that meal", () => {
    expect(planMealTime("Protein-forward breakfast within an hour of waking", "breakfast")).toBeNull();
    expect(planMealTime("", "breakfast")).toBeNull();
  });
});
