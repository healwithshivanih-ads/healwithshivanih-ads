import { describe, it, expect } from "vitest";
import { accountPlanLine } from "./client-app";

describe("accountPlanLine", () => {
  it("says the weeks once for a continuing programme", () => {
    expect(accountPlanLine("Phase 3 · your next 26 weeks", 26, true, null)).toBe("Phase 3 · your next 26 weeks");
  });
  it("adds the length to a first plan's goal label", () => {
    expect(accountPlanLine("calm & sleep reset", 12, true, null)).toBe("Calm & sleep reset · 12 weeks");
  });
  it("maintenance says maintenance and when it runs to, never weeks (Naz, 11 Dec 2026)", () => {
    expect(accountPlanLine("Phase 3 · your next 26 weeks", 26, false, "20th April 2027")).toBe("Maintenance · until 20th April 2027");
    expect(accountPlanLine("Phase 3", 26, false, "")).toBe("Maintenance");
  });
});
