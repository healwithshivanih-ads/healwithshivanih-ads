import { describe, expect, it } from "vitest";
import { changePushPreview, monthlyText, parseMonthly } from "./monthly-checkin";

const ok = { energy: "better", digestion: "same", sleep: "worse", flare: "no", change: "no", changeNote: "ignored" };

describe("monthly check-in (maintenance, 6 Dec 2026)", () => {
  it("accepts five valid answers and drops the note when nothing changed", () => {
    expect(parseMonthly(ok)).toEqual({ ...ok, changeNote: "" });
  });

  it("refuses a missing or unknown answer", () => {
    expect(parseMonthly({ ...ok, sleep: undefined })).toBeNull();
    expect(parseMonthly({ ...ok, energy: "great" })).toBeNull();
    expect(parseMonthly(null)).toBeNull();
  });

  it("writes one line per answer for the coach", () => {
    const m = parseMonthly({ ...ok, change: "yes", changeNote: "  Started thyroxine  " })!;
    expect(monthlyText(m, "December 2026")).toBe(
      [
        "Monthly check-in (December 2026)",
        "Energy: Better",
        "Digestion: Same",
        "Sleep: Worse",
        "Anything flared up: No",
        "New medicine, diagnosis or pregnancy: YES",
        "What changed: Started thyroxine",
      ].join("\n"),
    );
  });

  it("a yes to the fifth question always makes a push for the coach; a no never does", () => {
    expect(changePushPreview(parseMonthly({ ...ok, change: "yes", changeNote: "" })!)).toBe(
      "⚠ Monthly check-in: new medicine, diagnosis or pregnancy",
    );
    expect(changePushPreview(parseMonthly(ok)!)).toBeNull();
  });
});
