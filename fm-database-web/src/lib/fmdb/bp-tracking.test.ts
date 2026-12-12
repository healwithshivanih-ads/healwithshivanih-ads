/** Blood-pressure tracking: both readings kept, reminders only on the asked-for days. */
import { describe, expect, it } from "vitest";
import { bpDayNumber, bpFor, bpPhase, bpSlotForHour, bpSummary, foldBp, parseBpLines, parseBpTracking, type BpReading } from "./bp-tracking";
import { deriveReminders, effectiveReminders } from "./reminders-derive";

const r = (id: string, date: string, slot: "am" | "pm", sys: number, dia: number, ts = `${date}T0${slot === "am" ? 1 : 9}:00:00Z`): BpReading => ({
  id, date, slot, sys, dia, ts, time: slot === "am" ? "07:05" : "20:10",
});
const ASK = { id: "bpt-1", start: "2026-12-13", days: 7, status: "active" };
const ids = (today: string, ask: unknown = ASK) =>
  deriveReminders({}, { client_id: "c", bp_tracking: ask }, { todayIso: today }).map((x) => x.id).filter((x) => x.startsWith("bp-"));

describe("readings", () => {
  it("keeps the morning reading when the evening one is saved", () => {
    const all = foldBp([r("a", "2026-12-13", "am", 138, 88), r("b", "2026-12-13", "pm", 126, 80)]);
    expect(bpFor(all, "2026-12-13", "am")?.sys).toBe(138);
    expect(bpFor(all, "2026-12-13", "pm")?.sys).toBe(126);
  });
  it("a corrected reading replaces the one with its id", () => {
    const all = foldBp([r("a", "2026-12-13", "am", 182, 88, "2026-12-13T02:00:00Z"), r("a", "2026-12-13", "am", 128, 88, "2026-12-13T02:01:00Z")]);
    expect(all).toHaveLength(1);
    expect(all[0].sys).toBe(128);
  });
  it("skips torn and impossible lines", () => {
    const good = JSON.stringify(r("a", "2026-12-13", "am", 128, 82));
    expect(parseBpLines(`${good}\n{"id":"b"\n${JSON.stringify(r("c", "2026-12-13", "am", 80, 120))}\n`)).toHaveLength(1);
  });
  it("averages only the days asked for", () => {
    const s = bpSummary({ start: "2026-12-13", days: 7 }, [r("x", "2026-12-12", "am", 200, 100), r("a", "2026-12-13", "am", 140, 90), r("b", "2026-12-13", "pm", 120, 80)]);
    expect(s.all).toEqual({ n: 2, sys: 130, dia: 85 });
    expect(s.am?.sys).toBe(140);
  });
  it("2 pm is the line between morning and evening", () => {
    expect(bpSlotForHour(13)).toBe("am");
    expect(bpSlotForHour(14)).toBe("pm");
  });
});

describe("the days", () => {
  it("runs from the start through the last day", () => {
    const t = parseBpTracking(ASK)!;
    expect(["2026-12-12", "2026-12-13", "2026-12-19", "2026-12-20"].map((d) => bpPhase(t, d))).toEqual(["upcoming", "running", "running", "finished"]);
    expect(bpDayNumber(t, "2026-12-15")).toBe(3);
  });
});

describe("reminders", () => {
  it("only while running, morning and evening", () => {
    expect(ids("2026-12-12")).toEqual([]);
    expect(ids("2026-12-13")).toEqual(["bp-am", "bp-pm"]);
    expect(ids("2026-12-20")).toEqual([]);
    expect(ids("2026-12-14", { ...ASK, status: "ended" })).toEqual([]);
    expect(ids("2026-12-14", null)).toEqual([]);
  });
  it("are on by default at 7 am and 8 pm, and the client can silence or move them", () => {
    const d = deriveReminders({}, { client_id: "c", bp_tracking: ASK }, { todayIso: "2026-12-14" });
    const eff = effectiveReminders(d, { "bp-pm": { on: false }, "bp-am": { on: true, time: "06:30", time_custom: true } });
    expect(effectiveReminders(d, {}).filter((x) => x.id.startsWith("bp-")).map((x) => [x.time, x.on])).toEqual([["07:00", true], ["20:00", true]]);
    expect(eff.find((x) => x.id === "bp-am")?.time).toBe("06:30");
    expect(eff.find((x) => x.id === "bp-pm")?.on).toBe(false);
  });
});
