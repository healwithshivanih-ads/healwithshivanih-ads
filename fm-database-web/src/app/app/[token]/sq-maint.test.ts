import { describe, expect, it } from "vitest";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import { blockResultsNote, coachWords, isMaint, maintLine, monthName } from "./sq-maint";

type D = Pick<ClientAppData, "endgame" | "sq">;
const data = (paidThrough: string | null, sharedOn: string, note = "Steady.") =>
  ({
    endgame: { paidThrough, paidThroughLabel: paidThrough ? "4 June 2027" : null },
    sq: { results: { sharedOn, note, bodyAge: null, groups: [] } },
  }) as unknown as D;

describe("maintenance in the new front", () => {
  it("is MAINTENANCE and GRACE only", () => {
    expect(isMaint({ mode: "MAINTENANCE" })).toBe(true);
    expect(isMaint({ mode: "GRACE" })).toBe(true);
    expect(isMaint({ mode: "ACTIVE" })).toBe(false);
    expect(isMaint({ mode: "LIBRARY" })).toBe(false);
  });

  it("says the end date where a programme says its week", () => {
    expect(maintLine(data("2027-06-04", ""))).toBe("Maintenance · until 4 June 2027");
    expect(maintLine({ endgame: null } as unknown as D)).toBe("Maintenance");
  });

  it("uses the coach's results note only when it was shared in this six-month block", () => {
    expect(blockResultsNote(data("2027-06-04", "2027-03-20"))).toBe("Steady.");
    expect(blockResultsNote(data("2027-06-04", "2026-12-04"))).toBe("Steady.");
    // a note from the programme months must not read as this block's read
    expect(blockResultsNote(data("2027-06-04", "2026-11-30"))).toBeNull();
    expect(blockResultsNote(data(null, "2027-03-20"))).toBeNull();
    expect(blockResultsNote(data("2027-06-04", "2027-03-20", ""))).toBeNull();
  });

  it("never shows the coach's name", () => {
    expect(coachWords("reach out to Shivani or a doctor")).toBe("reach out to your coach or a doctor");
  });

  it("names the month", () => {
    expect(monthName("2026-12")).toBe("December");
  });
});
