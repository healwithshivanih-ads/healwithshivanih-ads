import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mayBuyMaintenance, shows, STAGE_SURFACES } from "./app-surfaces";

// The coach's decisions, pinned. Changing what a stage shows means changing
// these lines on purpose, not a screen quietly defaulting to the programme.

describe("what each stage shows", () => {
  it("maintenance is light-touch (6 Dec 2026 screens; 8 Dec: no menu, no shopping list)", () => {
    for (const mode of ["MAINTENANCE", "GRACE"] as const) {
      for (const s of ["menu", "shoppingList", "printWeek", "dayRow", "cookAhead", "weekCount", "weeklyCheckin", "movement", "startCard"] as const) {
        expect(shows(mode, s), `${mode} must not show ${s}`).toBe(false);
      }
      for (const s of ["plateGuide", "recipeLibrary", "monthlyCheckin", "monthCard", "backOnTrack", "renew"] as const) {
        expect(shows(mode, s), `${mode} shows ${s}`).toBe(true);
      }
    }
  });

  it("the programme keeps its weekly machinery", () => {
    for (const mode of ["ACTIVE", "REVIEW"] as const) {
      for (const s of ["shoppingList", "printWeek", "dayRow", "cookAhead", "weekCount", "weeklyCheckin", "movement"] as const) {
        expect(shows(mode, s)).toBe(true);
      }
      expect(shows(mode, "monthlyCheckin")).toBe(false);
      expect(shows(mode, "plateGuide")).toBe(false);
    }
  });

  it("maintenance keeps its recipes, results, tests and supplements", () => {
    for (const s of ["recipeLibrary", "results", "labs", "supplements", "orderSupplements", "planRules", "vitals", "progress"] as const) {
      expect(shows("MAINTENANCE", s)).toBe(true);
    }
  });

  it("after it runs out, nothing keeps running (6 Dec canvas: recipes, supplement links, tests)", () => {
    for (const s of ["menu", "shoppingList", "movement", "weeklyCheckin", "monthlyCheckin", "renew", "dayRow"] as const) {
      expect(shows("LIBRARY", s)).toBe(false);
    }
    expect(shows("LIBRARY", "orderSupplements")).toBe(true);
    expect(shows("LIBRARY", "labs")).toBe(true);
  });

  it("covers every mode, and an unknown mode shows nothing extra", () => {
    expect(Object.keys(STAGE_SURFACES).sort()).toEqual(["ACTIVE", "GRACE", "LIBRARY", "MAINTENANCE", "REVIEW"]);
    expect(shows("SOMETHING_NEW", "shoppingList")).toBe(false);
    expect(shows(null, "dayRow")).toBe(false);
  });
});

describe("screens ask the table instead of checking the stage themselves", () => {
  // A screen that tests the mode string decides a stage rule on its own, which
  // is how maintenance fell through to the programme's screens (cl-019).
  // sq-maint.tsx is the maintenance screens' own file and may name its modes.
  const dir = path.join(__dirname, "..", "..", "app", "app", "[token]");
  const files = fs.readdirSync(dir).filter((f) => /^sq-.*\.tsx?$/.test(f) && !f.includes(".test.") && f !== "sq-maint.tsx");
  it.each(files)("%s", (f) => {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    expect(src).not.toMatch(/mode\s*[!=]==?\s*"(MAINTENANCE|GRACE|ACTIVE|REVIEW|LIBRARY)"/);
  });
});

// 9 Dec 2026: maintenance must never eat the full programme. A client in the
// programme, including its last two weeks, is never offered maintenance or
// able to pay for it; the coach moves her there.
describe("maintenance never undercuts the programme", () => {
  it("the programme, its review weeks and the library never show renew", () => {
    for (const mode of ["ACTIVE", "REVIEW", "LIBRARY"] as const) {
      expect(shows(mode, "renew"), `${mode} must not offer maintenance`).toBe(false);
    }
  });

  it("only a client already in maintenance, with a price offered, may pay", () => {
    expect(mayBuyMaintenance("MAINTENANCE", 1)).toBe(true);
    expect(mayBuyMaintenance("GRACE", 1)).toBe(true);
    for (const mode of ["ACTIVE", "REVIEW", "LIBRARY", "", null, undefined, "NONSENSE"]) {
      expect(mayBuyMaintenance(mode, 1), `${String(mode)} may not buy`).toBe(false);
    }
    // A short engagement gets no price, so not even maintenance can buy one.
    expect(mayBuyMaintenance("MAINTENANCE", 0)).toBe(false);
  });

  it("both payment routes check it on the server", () => {
    for (const r of ["pay", "subscribe"]) {
      const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/maintenance/[clientId]", r, "route.ts"), "utf8");
      expect(src, `${r} route must call mayBuyMaintenance`).toMatch(/mayBuyMaintenance\(/);
    }
  });
});
