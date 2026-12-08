/**
 * "Your plan's rules" (8 Dec 2026). The v2 front had no screen for the plan's
 * guidelines or food lines, so cl-911 would never have seen "avoid
 * ibuprofen-type painkillers" or the rest-before-your-blood-test rule.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import { hasPlanRules, SqRulesSheet } from "./sq-sheets";

const data = {
  guidelines: [
    { id: "p3", name: "Avoid ibuprofen-type painkillers", details: "You have reacted to these before.\nAsk your doctor which one suits you.", kind: "guideline" },
  ],
  planRef: { foodRules: { eat: ["Curd or plain chaas every day"], avoid: ["Hidden salt: papad, pickle"] } },
} as unknown as ClientAppData;

describe("Your plan's rules", () => {
  it("shows each guideline with every line of its note, then the food lines", () => {
    const html = renderToStaticMarkup(<SqRulesSheet data={data} />);
    expect(html).toContain("Avoid ibuprofen-type painkillers");
    expect(html).toContain("Ask your doctor which one suits you.");
    expect(html).toContain("Curd or plain chaas every day");
    expect(html).toContain("Hidden salt: papad, pickle");
    expect(html.indexOf("ibuprofen")).toBeLessThan(html.indexOf("chaas"));
  });

  it("is offered only when the plan has something to show", () => {
    expect(hasPlanRules(data)).toBe(true);
    expect(hasPlanRules({ guidelines: [], planRef: { foodRules: { eat: [], avoid: [] } } } as unknown as ClientAppData)).toBe(false);
    expect(hasPlanRules({ guidelines: [] } as unknown as ClientAppData)).toBe(false);
  });
});
