import { describe, expect, it } from "vitest";
import { foldMenuSwaps, parseMenuSwapLines, swapKey, type MenuSwapLine } from "./menu-swaps";

const line = (o: Partial<MenuSwapLine>): MenuSwapLine => ({
  ts: "2026-12-07T10:00:00Z",
  plan: "p1",
  week: 2,
  dow: "Mon",
  slot: "Lunch",
  to: "Rajma chawal",
  ...o,
});

describe("menu swaps stick per plan, week, day and meal", () => {
  it("the newest pick wins and a pick back to the plan clears the day", () => {
    const lines = [
      line({ ts: "2026-12-07T10:00:00Z", to: "Rajma chawal" }),
      line({ ts: "2026-12-07T11:00:00Z", to: "Chole + rice" }),
      line({ ts: "2026-12-07T09:00:00Z", dow: "Tue", to: "Khichdi" }),
      line({ ts: "2026-12-07T12:00:00Z", dow: "Tue", to: null }),
    ];
    const m = foldMenuSwaps(lines, "p1");
    expect(m.get(swapKey(2, "Mon", "lunch"))).toBe("Chole + rice");
    expect(m.has(swapKey(2, "Tue", "Lunch"))).toBe(false);
  });

  it("another plan's swaps never carry over", () => {
    expect(foldMenuSwaps([line({ plan: "old-plan" })], "p1").size).toBe(0);
  });

  it("reads every host's lines and skips torn or foreign ones", () => {
    const raw = [JSON.stringify(line({})), "{torn", JSON.stringify({ ...line({}), dow: "Funday" }), ""].join("\n");
    expect(parseMenuSwapLines(raw)).toHaveLength(1);
  });
});
