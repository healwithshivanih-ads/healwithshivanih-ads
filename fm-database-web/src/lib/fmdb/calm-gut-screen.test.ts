/**
 * The in-app copy of the website's Calm Gut safety check (calm-gut-screen.ts).
 * Pins what must never drift: 12 questions in the website's order, the
 * self-harm answer ending the visit whatever is ticked, and the ticks.
 */
import { describe, expect, it } from "vitest";
import { CALM_GUT_SCREEN, evaluateScreen, istDate, screenIsFresh } from "./calm-gut-screen";

const allNo = () => Object.fromEntries(CALM_GUT_SCREEN.map((_, i) => [i, false])) as Record<number, boolean>;
const idx = (id: string) => CALM_GUT_SCREEN.findIndex((q) => q.id === id);

describe("Calm Gut safety check (app copy)", () => {
  it("has the website's 12 questions in the website's order", () => {
    expect(CALM_GUT_SCREEN.map((q) => q.id)).toEqual([
      "blood", "weight", "fever", "night", "family", "after50", "bloat50", "swallow", "chest",
      "mental", "selfharm", "epilepsy",
    ]);
    expect(CALM_GUT_SCREEN.filter((q) => q.crisis).map((q) => q.id)).toEqual(["selfharm"]);
  });

  it("never mentions a price or a price hold (the app has neither)", () => {
    for (const q of CALM_GUT_SCREEN) expect(q.card).not.toMatch(/price|held|₹/i);
  });

  it("all no: may continue", () => {
    expect(evaluateScreen(allNo()).mayContinue).toBe(true);
  });

  it("an unanswered question blocks", () => {
    const a = allNo();
    delete a[3];
    expect(evaluateScreen(a).mayContinue).toBe(false);
  });

  it("a part A yes needs the doctor tick", () => {
    const a = { ...allNo(), [idx("blood")]: true };
    expect(evaluateScreen(a).mayContinue).toBe(false);
    expect(evaluateScreen(a, { A: true }).mayContinue).toBe(true);
  });

  it("a part B yes needs the doctor-or-therapist tick", () => {
    const a = { ...allNo(), [idx("epilepsy")]: true };
    expect(evaluateScreen(a, { A: true }).mayContinue).toBe(false);
    expect(evaluateScreen(a, { B: true }).mayContinue).toBe(true);
  });

  it("the self-harm answer ends the visit, whatever is ticked", () => {
    const a = { ...allNo(), [idx("selfharm")]: true };
    const r = evaluateScreen(a, { A: true, B: true });
    expect(r.crisis).toBe(true);
    expect(r.mayContinue).toBe(false);
  });

  it("a screen counts on its day and the day after (IST)", () => {
    const now = new Date("2026-12-11T10:00:00Z");
    expect(istDate(now)).toBe("2026-12-11");
    expect(screenIsFresh("2026-12-11", now)).toBe(true);
    expect(screenIsFresh("2026-12-10", now)).toBe(true);
    expect(screenIsFresh("2026-12-09", now)).toBe(false);
    expect(screenIsFresh("yesterday", now)).toBe(false);
  });
});
