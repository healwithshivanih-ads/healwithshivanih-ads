import { describe, expect, it } from "vitest";

import { buildLabCheckpoints, clientRemedyName } from "./client-app";
describe("clientRemedyName", () => {
  it("drops the condition from a remedy name", () => {
    expect(clientRemedyName("Psyllium Husk with Fresh Yogurt for Irritable Bowel Syndrome")).toBe("Psyllium Husk with Fresh Yogurt");
    expect(clientRemedyName("Jeera Water")).toBe("Jeera Water");
  });
});

describe("buildLabCheckpoints — each lab order at its own due week", () => {
  // cl-911's real shape: creatinine repeat in 2 weeks, CBC at 8, the rest at 12
  const orders = [
    { name: "Cystatin C", dueWeek: null },
    { name: "Creatinine", dueWeek: 2 },
    { name: "Complete blood count", dueWeek: 8 },
    { name: "Homocysteine", dueWeek: 12 },
    { name: "Uric acid", dueWeek: 12 },
  ];
  const base = { orders, recheckWeek: 11, totalWeeks: 12, week: 1, baselineVal: "" };

  it("puts a 2-week repeat at week 2, not at the recheck week", () => {
    const list = buildLabCheckpoints(base);
    expect(list.map((c) => c.label)).toEqual(["Week 0", "Week 2", "Week 8", "Week 11", "Week 12"]);
    expect(list[1]).toMatchObject({ sub: "First retest", value: "Creatinine", state: "next" });
    // whole names: "Cystatin" / "Complete" alone read as nothing on the phone
    expect(list[3].value).toBe("Cystatin C");
    expect(list[2].value).toBe("Complete blood count");
  });

  it("orders due at the plan's end join the full-panel row", () => {
    const last = buildLabCheckpoints(base).at(-1)!;
    expect(last.value).toMatch(/Homocysteine · Uric acid/);
    expect(last.sub).toBe("Final retest");
    expect(last.value).toMatch(/full review with your coach/);
  });

  it("marks the next upcoming checkpoint, later ones still to do", () => {
    const list = buildLabCheckpoints({ ...base, week: 5 });
    expect(list.find((c) => c.label === "Week 8")!.state).toBe("next");
    expect(list.find((c) => c.label === "Week 11")!.state).toBe("todo");
  });

  it("no lab orders: one retest at the recheck week, as before", () => {
    const list = buildLabCheckpoints({ ...base, orders: [] });
    expect(list.map((c) => c.label)).toEqual(["Week 0", "Week 11", "Week 12"]);
  });
});
