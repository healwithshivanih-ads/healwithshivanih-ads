/** The blood-pressure card on Today, as drawn. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BpReading } from "@/lib/fmdb/bp-tracking";
import { SqBpCard, bpHeadline } from "./sq-bp";
import { bpDayText } from "./sq-everything";

const am: BpReading = { id: "a", date: "2026-12-14", time: "07:05", slot: "am", sys: 128, dia: 82, ts: "t" };
const pm: BpReading = { ...am, id: "b", time: "20:10", slot: "pm", sys: 122, dia: 80 };
const draw = (readings: BpReading[], hour: number, today = "2026-12-14", tracking: { start: string; days: number } | null = { start: "2026-12-13", days: 7 }) =>
  renderToStaticMarkup(<SqBpCard bp={{ tracking, readings, add: () => {} }} token="t" today={today} hour={hour} onRemind={() => {}} />);

describe("SqBpCard", () => {
  it("morning: the two number boxes are already open", () => {
    const h = draw([], 7);
    expect(h).toContain("Day 2 of 7");
    expect(h).toContain("Take your morning reading");
    expect(h).toContain("Top number");
    expect(h).toContain("Bottom number");
  });
  it("after the morning reading: shows it, closes the boxes, points to the evening", () => {
    const h = draw([am], 9);
    expect(h).toContain("128/82");
    expect(h).toContain("Next one this evening");
    expect(h).not.toContain("Top number");
  });
  it("evening: asks again, with the morning still there", () => {
    const h = draw([am], 20);
    expect(h).toContain("128/82");
    expect(h).toContain("Take your evening reading");
    expect(h).toContain("Top number");
  });
  it("nothing when not asked for, not started, or finished", () => {
    expect(draw([], 7, "2026-12-14", null)).toBe("");
    expect(draw([], 7, "2026-12-12")).toBe("");
    expect(draw([], 7, "2026-12-20")).toBe("");
  });
  it("both done", () => expect(bpHeadline(true, true, "pm", false)).toBe("Both readings done today. Thank you."));
});

it("the entries list shows both readings of a day", () => {
  expect(bpDayText([am, pm], "2026-12-14", 125, 81)).toBe("Morning 128/82 · Evening 122/80");
  expect(bpDayText([], "2026-12-01", 130, 85)).toBe("130/85");
});
